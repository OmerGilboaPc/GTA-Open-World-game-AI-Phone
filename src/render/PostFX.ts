import * as THREE from 'three';
import {
  BlendFunction,
  BloomEffect,
  EffectComposer,
  EffectPass,
  Effect,
  FXAAEffect,
  RenderPass,
  SMAAEffect,
  SMAAPreset,
  EdgeDetectionMode,
  EffectAttribute,
} from 'postprocessing';
// @ts-ignore - n8ao ships without type declarations
import { N8AOPostPass } from 'n8ao';
import type { QualitySettings } from '../core/Quality';

// Final grade: exposure -> filmic tone mapping -> cinematic grading
// (contrast, saturation, split toning) -> vignette -> fine grain.
const GRADE_FRAG = /* glsl */ `
uniform float exposure;
uniform float contrast;
uniform float saturation;
uniform vec3 shadowTint;
uniform vec3 highlightTint;
uniform float vignette;
uniform float grain;
uniform float time;
uniform float speedBlur;
uniform vec3 whiteBalance;
uniform float flash;
uniform float fade;
uniform vec3 fadeColor;

vec3 rrtOdt(vec3 v) {
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}
vec3 acesFitted(vec3 c) {
  const mat3 inM = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 outM = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  c *= 1.0 / 0.6;
  c = inM * c;
  c = rrtOdt(c);
  c = outM * c;
  return clamp(c, 0.0, 1.0);
}
float gHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 c = inputColor.rgb;
  if (speedBlur > 0.001) {
    vec2 dir = uv - 0.5;
    vec3 acc = c;
    for (int i = 1; i < 6; i++) {
      acc += texture2D(inputBuffer, uv - dir * float(i) * 0.012 * speedBlur).rgb;
    }
    c = mix(c, acc / 6.0, smoothstep(0.1, 0.5, length(dir)));
  }
  c *= exposure * whiteBalance;
  c += flash;
  c = acesFitted(c);
  // perceptual grading in gamma space
  vec3 g = pow(max(c, 0.0), vec3(1.0 / 2.2));
  float l = dot(g, vec3(0.2126, 0.7152, 0.0722));
  g = mix(vec3(l), g, saturation);
  g = (g - 0.5) * contrast + 0.5;
  g += shadowTint * pow(1.0 - l, 3.0) + highlightTint * pow(l, 3.0);
  // vignette
  vec2 d = uv - 0.5;
  d.x *= 1.25;
  float v = 1.0 - vignette * smoothstep(0.25, 0.85, length(d));
  g *= v;
  g += (gHash(uv * 1024.0 + fract(time) * 97.0) - 0.5) * grain;
  g = mix(g, fadeColor, fade);
  c = pow(clamp(g, 0.0, 1.0), vec3(2.2));
  outputColor = vec4(c, inputColor.a);
}
`;

export class GradeEffect extends Effect {
  constructor() {
    super('GradeEffect', GRADE_FRAG, {
      blendFunction: BlendFunction.SET,
      attributes: EffectAttribute.CONVOLUTION,
      uniforms: new Map<string, THREE.Uniform>([
        ['exposure', new THREE.Uniform(1)],
        ['contrast', new THREE.Uniform(1.06)],
        ['saturation', new THREE.Uniform(1.12)],
        ['shadowTint', new THREE.Uniform(new THREE.Vector3(-0.012, 0.004, 0.02))],
        ['highlightTint', new THREE.Uniform(new THREE.Vector3(0.02, 0.008, -0.015))],
        ['vignette', new THREE.Uniform(0.32)],
        ['grain', new THREE.Uniform(0.018)],
        ['time', new THREE.Uniform(0)],
        ['speedBlur', new THREE.Uniform(0)],
        ['whiteBalance', new THREE.Uniform(new THREE.Vector3(1, 1, 1))],
        ['flash', new THREE.Uniform(0)],
        ['fade', new THREE.Uniform(0)],
        ['fadeColor', new THREE.Uniform(new THREE.Vector3(0, 0, 0))],
      ]),
    });
  }
  u(name: string) {
    return this.uniforms.get(name)!;
  }
}

export class PostFX {
  composer: EffectComposer;
  renderPass: RenderPass;
  ao: any = null;
  bloom: BloomEffect;
  grade: GradeEffect;
  private mainPass: EffectPass;
  private aaPass: EffectPass | null = null;

  constructor(
    private renderer: THREE.WebGLRenderer,
    private scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
    private quality: QualitySettings,
  ) {
    this.composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType, multisampling: 0 });
    this.renderPass = new RenderPass(scene, camera);
    this.bloom = new BloomEffect({
      mipmapBlur: true,
      luminanceThreshold: 1.0,
      luminanceSmoothing: 0.35,
      intensity: 0.75,
      radius: 0.78,
      levels: 7,
    });
    this.grade = new GradeEffect();
    this.mainPass = new EffectPass(camera, this.bloom, this.grade);
    this.build();
  }

  private build() {
    this.composer.removeAllPasses();
    this.composer.addPass(this.renderPass);
    if (this.quality.ao) {
      try {
        if (!this.ao) {
          const size = new THREE.Vector2();
          this.renderer.getDrawingBufferSize(size);
          this.ao = new N8AOPostPass(this.scene, this.camera, size.x, size.y);
          const c = this.ao.configuration;
          c.aoRadius = 2.2;
          c.distanceFalloff = 1.2;
          c.intensity = 2.4;
          c.aoSamples = 8;
          c.denoiseSamples = 4;
          c.denoiseRadius = 8;
          c.gammaCorrection = false;
          c.color = new THREE.Color(0, 0, 0);
        }
        this.ao.configuration.halfRes = this.quality.aoHalfRes;
        this.composer.addPass(this.ao);
      } catch (e) {
        console.warn('AO unavailable', e);
        this.ao = null;
      }
    }
    this.bloom.blendMode.opacity.value = this.quality.bloom ? 1 : 0;
    this.composer.addPass(this.mainPass);
    if (this.quality.smaa) {
      this.aaPass = new EffectPass(this.camera, new SMAAEffect({ preset: SMAAPreset.HIGH, edgeDetectionMode: EdgeDetectionMode.COLOR }));
    } else {
      this.aaPass = new EffectPass(this.camera, new FXAAEffect());
    }
    this.composer.addPass(this.aaPass);
  }

  setQuality(q: QualitySettings) {
    const changed = q.ao !== this.quality.ao || q.smaa !== this.quality.smaa || q.aoHalfRes !== this.quality.aoHalfRes;
    this.quality = q;
    if (changed) this.build();
    this.bloom.blendMode.opacity.value = q.bloom ? 1 : 0;
  }

  setSize(w: number, h: number) {
    this.composer.setSize(w, h, false);
  }

  render(dt: number) {
    this.grade.u('time').value += dt;
    this.composer.render(dt);
  }
}
