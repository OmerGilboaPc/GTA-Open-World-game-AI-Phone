import * as THREE from 'three';
import { MeshBuilder } from './MeshBuilder';

// Spatially chunked geometry batching: everything static is merged per
// (chunk, material) so the city renders in few draw calls while still being
// frustum- and distance-culled per chunk.

export interface MatSpec {
  material: THREE.Material;
  castShadow?: boolean;
  receiveShadow?: boolean;
  /** Hide this material's chunk meshes beyond this distance. */
  maxDist?: number;
  extra?: Record<string, number>;
  renderOrder?: number;
}

export class ChunkSet {
  readonly group = new THREE.Group();
  private builders = new Map<string, MeshBuilder>();
  private meshes: THREE.Mesh[] = [];
  private specs: Record<string, MatSpec> = {};

  constructor(
    readonly size = 120,
    readonly name = 'chunks',
  ) {
    this.group.name = name;
  }

  define(name: string, spec: MatSpec) {
    this.specs[name] = spec;
  }

  key(mat: string, x: number, z: number) {
    const cx = Math.floor(x / this.size);
    const cz = Math.floor(z / this.size);
    return `${mat}|${cx}|${cz}`;
  }

  /** Builder for material `mat` in the chunk containing (x, z). */
  get(mat: string, x: number, z: number): MeshBuilder {
    const k = this.key(mat, x, z);
    let b = this.builders.get(k);
    if (!b) {
      const spec = this.specs[mat];
      if (!spec) throw new Error('undefined material ' + mat);
      b = new MeshBuilder(spec.extra ?? {});
      this.builders.set(k, b);
    }
    b.setMatrix(null);
    return b;
  }

  finalize() {
    for (const [k, b] of this.builders) {
      if (b.isEmpty()) continue;
      const [mat] = k.split('|');
      const spec = this.specs[mat];
      const geo = b.build();
      const mesh = new THREE.Mesh(geo, spec.material);
      mesh.castShadow = spec.castShadow ?? false;
      mesh.receiveShadow = spec.receiveShadow ?? true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      if (spec.renderOrder !== undefined) mesh.renderOrder = spec.renderOrder;
      mesh.userData.maxDist = spec.maxDist ?? Infinity;
      mesh.name = k;
      this.group.add(mesh);
      this.meshes.push(mesh);
    }
    this.builders.clear();
    this.group.matrixAutoUpdate = false;
    return this.group;
  }

  /** Distance-based visibility (call every few frames). `hidden` materials are skipped entirely. */
  updateVisibility(cam: THREE.Vector3, distMul = 1, hidden: Set<string> | null = null) {
    for (const m of this.meshes) {
      if (hidden && hidden.has(m.name.slice(0, m.name.indexOf('|')))) {
        m.visible = false;
        continue;
      }
      const md = m.userData.maxDist as number;
      if (md === Infinity) {
        m.visible = true;
        continue;
      }
      const s = m.geometry.boundingSphere!;
      const d = s.center.distanceTo(cam) - s.radius;
      m.visible = d < md * distMul;
    }
  }

  stats() {
    let tris = 0;
    for (const m of this.meshes) tris += (m.geometry.index?.count ?? 0) / 3;
    return { meshes: this.meshes.length, tris };
  }
}
