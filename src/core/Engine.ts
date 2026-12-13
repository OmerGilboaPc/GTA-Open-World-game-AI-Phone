import * as THREE from 'three';
import { detectTier, qualityFor, TIERS, type QualitySettings, type QualityTier } from './Quality';
import { TextureFactory } from '../render/TextureFactory';
import { Environment } from '../env/Environment';
import { PostFX } from '../render/PostFX';
import { G, installShaderChunks, patchObject } from '../render/Globals';

export type Updater = (dt: number, time: number) => void;

export class Engine {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly textures: TextureFactory;
  env!: Environment;
  post!: PostFX;
  quality: QualitySettings;
  autoQuality = true;
  /** Disable dynamic resolution (?fixed) - used for deterministic screenshots. */
  fixedRes = new URLSearchParams(location.search).has('fixed');
  renderScale = 1;
  private updaters: Updater[] = [];
  private lateUpdaters: Updater[] = [];
  private last = 0;
  private running = false;
  private slowTime = 0;
  private fastTime = 0;
  private emaFrame = 16.7;
  fps = 60;
  frameCount = 0;
  elapsed = 0;
  onQualityChange?: (q: QualitySettings) => void;

  constructor(readonly canvas: HTMLCanvasElement) {
    installShaderChunks();
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      stencil: false,
      depth: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: new URLSearchParams(location.search).has('capture'),
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.info.autoReset = false;

    const tier = detectTier(this.renderer.getContext() as WebGL2RenderingContext);
    this.quality = qualityFor(tier);
    if (new URLSearchParams(location.search).has('q')) this.autoQuality = false;
    this.textures = new TextureFactory(this.renderer);
    this.textures.maxSize = this.quality.textureSize;
    this.textures.anisotropy = Math.min(this.quality.anisotropy, this.renderer.capabilities.getMaxAnisotropy());

    this.camera = new THREE.PerspectiveCamera(62, 1, 0.25, 6000);
    this.camera.position.set(0, 2, 10);
    this.scene.add(this.camera);
  }

  init() {
    this.env = new Environment(this.renderer, this.scene, this.camera, this.textures, this.quality);
    this.post = new PostFX(this.renderer, this.scene, this.camera, this.quality);
    this.resize();
    window.addEventListener('resize', () => this.resize());
    window.visualViewport?.addEventListener('resize', () => this.resize());
  }

  resize() {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const pr = Math.min(window.devicePixelRatio || 1, this.quality.maxPixelRatio) * this.renderScale;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    this.camera.aspect = w / h;
    // wider FOV in landscape phones keeps the character framed comfortably
    this.camera.updateProjectionMatrix();
    this.post?.setSize(w, h);
    if (this.env) {
      this.env.csm.updateFrustums();
      this.env.tuneShadowBias();
    }
  }

  setTier(tier: QualityTier, manual = false) {
    if (manual) {
      localStorage.setItem('sb.quality', tier);
      this.autoQuality = false;
    }
    if (tier === this.quality.tier) return;
    this.quality = qualityFor(tier);
    this.renderScale = 1;
    this.env.setQuality(this.quality);
    this.post.setQuality(this.quality);
    this.resize();
    this.onQualityChange?.(this.quality);
  }

  setAuto() {
    localStorage.removeItem('sb.quality');
    this.autoQuality = true;
  }

  add(obj: THREE.Object3D) {
    patchObject(obj);
    this.scene.add(obj);
  }

  onUpdate(fn: Updater) {
    this.updaters.push(fn);
  }
  onLateUpdate(fn: Updater) {
    this.lateUpdaters.push(fn);
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    const loop = (t: number) => {
      if (!this.running) return;
      requestAnimationFrame(loop);
      this.frame(t);
    };
    requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
  }

  private frame(t: number) {
    const rawDt = (t - this.last) / 1000;
    this.last = t;
    const dt = Math.min(Math.max(rawDt, 0), 0.1);
    this.elapsed += dt;
    this.frameCount++;
    G.uTime.value = this.elapsed;
    this.renderer.info.reset();

    for (const u of this.updaters) u(dt, this.elapsed);
    this.env.update(dt);
    for (const u of this.lateUpdaters) u(dt, this.elapsed);
    this.env.updateShadows();
    this.post.grade.u('exposure').value = this.env.exposure;
    this.post.render(dt);
    this.adapt(rawDt * 1000);
  }

  /** Dynamic resolution + automatic tier fallback from measured frame time. */
  private adapt(ms: number) {
    if (ms <= 0 || ms > 500) return;
    this.emaFrame += (ms - this.emaFrame) * 0.05;
    this.fps = 1000 / this.emaFrame;
    if (this.elapsed < 3 || this.fixedRes) return;
    const target = 1000 / this.quality.targetFps;
    const dt = ms / 1000;
    if (this.emaFrame > target * 1.15) {
      this.slowTime += dt;
      this.fastTime = 0;
    } else if (this.emaFrame < target * 0.82) {
      this.fastTime += dt;
      this.slowTime = 0;
    } else {
      this.slowTime = Math.max(0, this.slowTime - dt);
      this.fastTime = Math.max(0, this.fastTime - dt);
    }
    if (this.slowTime > 1.2) {
      this.slowTime = 0;
      if (this.renderScale > this.quality.minRenderScale + 0.01) {
        this.renderScale = Math.max(this.quality.minRenderScale, this.renderScale - 0.1);
        this.resize();
      } else if (this.autoQuality) {
        const i = TIERS.indexOf(this.quality.tier);
        if (i > 0) this.setTier(TIERS[i - 1]);
      }
    } else if (this.fastTime > 4) {
      this.fastTime = 0;
      if (this.renderScale < 1) {
        this.renderScale = Math.min(1, this.renderScale + 0.05);
        this.resize();
      }
    }
  }
}
