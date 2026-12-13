import * as THREE from 'three';
import { patchMaterial } from '../render/Globals';

// Soft contact shadows: one instanced draw of blurred ellipses under every
// character and vehicle. They ground objects that are too far away for the
// shadow cascades (or that skip casting to save draw calls) and add the dark
// contact occlusion right under feet and tyres.

export class BlobShadows {
  readonly mesh: THREE.InstancedMesh;
  private n = 0;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private s = new THREE.Vector3();
  private p = new THREE.Vector3();
  private c = new THREE.Color();
  private static Y = new THREE.Vector3(0, 1, 0);

  constructor(readonly max = 160) {
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      fog: false,
    });
    // through patchMaterial: the engine re-patches every scene material and
    // would drop a bare onBeforeCompile
    patchMaterial(mat, {
      key: 'blob',
      noShadows: true,
      custom: (s) => {
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vB;\nvarying float vS;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
           vB = uv * 2.0 - 1.0;
           #ifdef USE_INSTANCING_COLOR
             vS = instanceColor.r;
           #else
             vS = 1.0;
           #endif`,
        );
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vB;\nvarying float vS;')
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           float r = length(vB);
           diffuseColor.a = vS * (1.0 - smoothstep(0.15, 1.0, r)) * (1.0 - smoothstep(0.0, 1.0, r));`,
        );
      },
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.setColorAt(0, this.c.setRGB(1, 1, 1));
    this.mesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    this.mesh.count = 0;
    this.mesh.name = 'blobShadows';
  }

  begin() {
    this.n = 0;
  }

  /** Ellipse of size w (across) x l (along heading) metres. */
  add(x: number, y: number, z: number, w: number, l: number, heading: number, strength: number) {
    if (this.n >= this.max || strength <= 0.01) return;
    this.q.setFromAxisAngle(BlobShadows.Y, heading);
    this.p.set(x, y + 0.03, z);
    this.s.set(w, 1, l);
    this.m.compose(this.p, this.q, this.s);
    this.mesh.setMatrixAt(this.n, this.m);
    this.mesh.setColorAt(this.n, this.c.setRGB(strength, 0, 0));
    this.n++;
  }

  end() {
    this.mesh.count = this.n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}
