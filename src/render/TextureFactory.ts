import * as THREE from 'three';
import { GLSL_NOISE } from './glsl';

// GPU texture baking. Each material is described by a GLSL function and baked
// once at load into mip-mapped, anisotropically filtered textures, so the
// world gets high resolution PBR textures with zero download cost.

export interface BakeOptions {
  srgb?: boolean;
  mipmaps?: boolean;
  wrap?: THREE.Wrapping;
  type?: THREE.TextureDataType;
  anisotropy?: number;
  uniforms?: Record<string, THREE.IUniform>;
}

export interface PBRTextures {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  /** R: ambient occlusion, G: roughness, B: metalness */
  orm: THREE.Texture;
}

const VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

export class TextureFactory {
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private quad: THREE.Mesh;
  readonly cache = new Map<string, THREE.Texture>();
  readonly pbrCache = new Map<string, PBRTextures>();
  readonly targets = new Map<string, THREE.WebGLRenderTarget>();
  maxSize = 1024;
  anisotropy = 4;

  constructor(private renderer: THREE.WebGLRenderer) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.quad = new THREE.Mesh(geo);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  /** Bake a fragment program that defines `vec4 bake(vec2 uv)`. */
  bake(name: string, body: string, size: number, opts: BakeOptions = {}): THREE.Texture {
    const cached = this.cache.get(name);
    if (cached) return cached;
    size = Math.min(size, this.maxSize * (opts.type === THREE.HalfFloatType ? 1 : 2));
    const rt = new THREE.WebGLRenderTarget(size, size, {
      type: opts.type ?? THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      generateMipmaps: opts.mipmaps !== false,
      minFilter: opts.mipmaps !== false ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: opts.wrap ?? THREE.RepeatWrapping,
      wrapT: opts.wrap ?? THREE.RepeatWrapping,
      depthBuffer: false,
      colorSpace: opts.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace,
      anisotropy: opts.anisotropy ?? this.anisotropy,
    });
    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: `
        precision highp float;
        varying vec2 vUv;
        uniform float uSize;
        ${GLSL_NOISE}
        ${body}
        void main() { gl_FragColor = bake(vUv); }
      `,
      uniforms: { uSize: { value: size }, ...(opts.uniforms ?? {}) },
      depthTest: false,
      depthWrite: false,
    });
    this.quad.material = mat;
    const prev = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(rt);
    this.renderer.render(this.scene, this.camera);
    this.renderer.setRenderTarget(prev);
    mat.dispose();
    rt.texture.name = name;
    this.cache.set(name, rt.texture);
    this.targets.set(name, rt);
    return rt.texture;
  }

  /**
   * Bake a full PBR set from a material function:
   *   void surface(vec2 uv, out vec3 albedo, out float height, out float rough, out float ao, out float metal)
   * `uv` covers exactly one seamless tile.
   */
  bakePBR(name: string, surface: string, size: number, normalStrength = 1, extra: BakeOptions = {}): PBRTextures {
    const c = this.pbrCache.get(name);
    if (c) return c;
    const map = this.bake(
      name + ':albedo',
      `${surface}
      vec4 bake(vec2 uv) { vec3 a; float h, r, o, m; surface(uv, a, h, r, o, m); return vec4(clamp(a, 0.0, 1.0), 1.0); }`,
      size,
      { ...extra, srgb: true },
    );
    const normalMap = this.bake(
      name + ':normal',
      `${surface}
      float H(vec2 uv) { vec3 a; float h, r, o, m; surface(fract(uv), a, h, r, o, m); return h; }
      vec4 bake(vec2 uv) {
        float e = 1.0 / uSize;
        float hl = H(uv - vec2(e, 0.0)), hr = H(uv + vec2(e, 0.0));
        float hd = H(uv - vec2(0.0, e)), hu = H(uv + vec2(0.0, e));
        vec3 n = normalize(vec3((hl - hr) * ${normalStrength.toFixed(3)} * uSize * 0.01, (hd - hu) * ${normalStrength.toFixed(3)} * uSize * 0.01, 1.0));
        return vec4(n * 0.5 + 0.5, 1.0);
      }`,
      size,
      { ...extra, srgb: false },
    );
    const orm = this.bake(
      name + ':orm',
      `${surface}
      vec4 bake(vec2 uv) { vec3 a; float h, r, o, m; surface(uv, a, h, r, o, m); return vec4(clamp(o, 0.0, 1.0), clamp(r, 0.03, 1.0), clamp(m, 0.0, 1.0), 1.0); }`,
      size,
      { ...extra, srgb: false },
    );
    const set = { map, normalMap, orm };
    this.pbrCache.set(name, set);
    return set;
  }

  /** Convenience: a MeshStandardMaterial wired to a baked PBR set. */
  standard(set: PBRTextures, params: THREE.MeshStandardMaterialParameters = {}) {
    const m = new THREE.MeshStandardMaterial({
      map: set.map,
      normalMap: set.normalMap,
      roughnessMap: set.orm,
      metalnessMap: set.orm,
      aoMap: set.orm,
      roughness: 1,
      metalness: 1,
      ...params,
    });
    return m;
  }

  dispose() {
    for (const t of this.cache.values()) t.dispose();
    this.cache.clear();
    this.pbrCache.clear();
  }
}
