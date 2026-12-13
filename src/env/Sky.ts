import * as THREE from 'three';
import { GLSL_EQUIRECT, GLSL_NOISE } from '../render/glsl';
import { G } from '../render/Globals';
import type { TextureFactory } from '../render/TextureFactory';

// Physically based sky: single-scattering Rayleigh/Mie atmosphere integrated
// into a small equirectangular LUT whenever the sun moves, then a full-res sky
// dome adds the sun/moon discs, stars and two lit cloud layers.

const LUT_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform float uSunI;
uniform float uMoonI;
uniform float uMie;
uniform float uOvercast;
uniform vec3 uOvercastColor;
uniform vec3 uNightColor;
${GLSL_EQUIRECT}
const float PI = 3.14159265;
const float PR = 6360e3;
const float AR = 6420e3;
const vec3 BR = vec3(5.802e-6, 13.558e-6, 33.1e-6);
const vec3 BO = vec3(0.65e-6, 1.881e-6, 0.085e-6); // ozone absorption
const float HR = 8000.0;
const float HM = 1200.0;

vec2 rsi(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - r * r;
  float d = b * b - c;
  if (d < 0.0) return vec2(1e9, -1e9);
  d = sqrt(d);
  return vec2(-b - d, -b + d);
}

vec3 scatter(vec3 rd, vec3 L, float bm) {
  vec3 ro = vec3(0.0, PR + 30.0, 0.0);
  float tmax = rsi(ro, rd, AR).y;
  vec2 g = rsi(ro, rd, PR);
  if (g.x > 0.0) tmax = min(tmax, g.x);
  const int N = 20;
  float ds = tmax / float(N);
  vec3 sumR = vec3(0.0), sumM = vec3(0.0);
  float odR = 0.0, odM = 0.0;
  float mu = dot(rd, L);
  for (int i = 0; i < N; i++) {
    vec3 p = ro + rd * (float(i) + 0.5) * ds;
    float h = length(p) - PR;
    float hr = exp(-h / HR) * ds;
    float hm = exp(-h / HM) * ds;
    odR += hr; odM += hm;
    vec2 lg = rsi(p, L, PR);
    if (lg.x > 0.0) continue;
    float lt = rsi(p, L, AR).y;
    float lds = lt / 6.0;
    float lodR = 0.0, lodM = 0.0;
    for (int j = 0; j < 6; j++) {
      vec3 q = p + L * (float(j) + 0.5) * lds;
      float lh = length(q) - PR;
      lodR += exp(-lh / HR) * lds;
      lodM += exp(-lh / HM) * lds;
    }
    vec3 tau = BR * (odR + lodR) + bm * 1.1 * (odM + lodM) + BO * (odR + lodR) * 2.5;
    vec3 att = exp(-tau);
    sumR += att * hr;
    sumM += att * hm;
  }
  float pR = 3.0 / (16.0 * PI) * (1.0 + mu * mu);
  float gg = 0.78;
  float pM = 3.0 / (8.0 * PI) * ((1.0 - gg * gg) * (1.0 + mu * mu)) / ((2.0 + gg * gg) * pow(1.0 + gg * gg - 2.0 * gg * mu, 1.5));
  // cheap multiple-scattering lift so the sky never goes unnaturally dark at dusk
  vec3 ms = sumR * BR * 0.05;
  return sumR * BR * pR + sumM * bm * pM + ms;
}

void main() {
  vec3 rd = sbEquirectToDir(vUv);
  float below = rd.y;
  rd.y = max(rd.y, 0.0) + 0.002;
  rd = normalize(rd);
  vec3 c = scatter(rd, uSunDir, uMie) * uSunI;
  // Horizon haze: single scattering turns the horizon brown; real skies stay
  // bright and milky there thanks to multiple scattering. Blend towards a
  // desaturated, slightly lifted sample taken a few degrees up.
  {
    vec3 rdH = normalize(vec3(rd.x, 0.075, rd.z));
    vec3 cH = scatter(rdH, uSunDir, uMie) * uSunI;
    float lum = dot(cH, vec3(0.2126, 0.7152, 0.0722));
    vec3 haze = mix(cH, vec3(lum) * vec3(0.97, 1.0, 1.04), 0.5) * 1.12;
    c = mix(c, haze, exp(-rd.y * 16.0));
  }
  if (uMoonI > 0.0) c += scatter(rd, uMoonDir, uMie) * uMoonI;
  c += uNightColor * (0.4 + 0.6 * pow(1.0 - rd.y, 3.0));
  // overcast: flat, slightly brighter towards the horizon
  float ol = 0.75 + 0.25 * pow(1.0 - rd.y, 2.0);
  c = mix(c, uOvercastColor * ol, uOvercast);
  // below the horizon: dim towards a hazy sea colour
  if (below < 0.0) c *= mix(1.0, 0.45, clamp(-below * 1.5, 0.0, 1.0));
  gl_FragColor = vec4(c, 1.0);
}
`;

const DOME_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}
`;

const DOME_FRAG = /* glsl */ `
precision highp float;
varying vec3 vDir;
uniform sampler2D uSkyTex;
uniform sampler2D uNoiseTex;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform vec3 uSunColor;
uniform vec3 uMoonColor;
uniform float uTime;
uniform float uNight;
uniform float uCover;
uniform float uCloudDark;
uniform vec3 uCloudAmbient;
uniform vec3 uCloudSun;
uniform vec2 uWind;
uniform float uLightning;
uniform float uStarVis;
uniform float uSunVis;
uniform float uCloudDetail;
uniform float uEnvPass;
${GLSL_EQUIRECT}
${GLSL_NOISE}

float cloudNoise(vec2 p) {
  vec4 n1 = texture2D(uNoiseTex, p);
  float base = n1.r * 0.62 + n1.g * 0.38;
  if (uCloudDetail > 1.5) {
    vec4 n2 = texture2D(uNoiseTex, p * 4.1 + vec2(0.31, 0.17) + uWind * 0.6);
    base = base - (n2.b * 0.18 + n2.a * 0.07) + 0.12;
  }
  return base;
}
float cloudDensity(vec2 p, float cover) {
  float n = cloudNoise(p);
  float c = 1.0 - cover;
  return smoothstep(c - 0.04, c + 0.3, n);
}

float hg(float mu, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (12.566 * pow(1.0 + g2 - 2.0 * g * mu, 1.5));
}

void main() {
  vec3 rd = normalize(vDir);
  vec3 col = texture2D(uSkyTex, sbDirToEquirect(rd)).rgb;
  float sunMu = dot(rd, uSunDir);
  float horizon = smoothstep(-0.02, 0.03, rd.y);

  // stars
  if (uStarVis > 0.001 && rd.y > 0.0) {
    vec3 sp = rd * 420.0;
    vec3 cell = floor(sp);
    float h = sbHash13(cell);
    if (h > 0.9975) {
      vec3 f = fract(sp) - 0.5;
      float s = smoothstep(0.18, 0.0, length(f));
      float tw = 0.65 + 0.35 * sin(uTime * (2.0 + h * 7.0) + h * 100.0);
      col += vec3(0.85, 0.9, 1.0) * s * tw * uStarVis * (h - 0.9975) * 2400.0 * horizon;
    }
    // faint milky band
    float band = exp(-pow(dot(rd, normalize(vec3(0.3, 0.2, 0.93))) * 3.2, 2.0));
    col += vec3(0.05, 0.055, 0.075) * band * sbFbm(rd.xz * 9.0, 4) * uStarVis * horizon;
  }

  // moon disc with phase-free shading and maria
  float moonMu = dot(rd, uMoonDir);
  if (moonMu > 0.9995) {
    vec3 mt = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0)));
    vec3 mb = cross(mt, uMoonDir);
    vec2 mp = vec2(dot(rd, mt), dot(rd, mb)) / 0.0316;
    float r = length(mp);
    float disc = smoothstep(1.0, 0.94, r);
    float maria = sbFbm(mp * 2.3 + 3.0, 4);
    vec3 mcol = uMoonColor * (0.75 + 0.25 * smoothstep(0.35, 0.65, maria)) * (1.0 - 0.35 * r * r);
    col = mix(col, mcol * 3.5, disc * horizon);
  }
  col += uMoonColor * 0.25 * pow(max(moonMu, 0.0), 600.0) * horizon;

  // sun disc with limb darkening
  float sunR = 0.99996;
  if (sunMu > sunR - 0.0001) {
    float t = clamp((sunMu - sunR) / (1.0 - sunR), 0.0, 1.0);
    float limb = 0.55 + 0.45 * sqrt(t);
    col += uSunColor * smoothstep(sunR - 0.00002, sunR + 0.00001, sunMu) * limb * 60.0 * uSunVis * horizon;
  }

  // clouds: low cumulus layer + high cirrus, both lit by sun & sky ambient
  if (rd.y > 0.0 && (uCover > 0.01)) {
    float t = 1.0 / max(rd.y, 0.02);
    // cloud deck ~1.4 km up; one noise tile spans ~4.5 km
    vec2 p = rd.xz * t * 0.17 + uWind * uTime * 0.0016;
    float d = cloudDensity(p, uCover);
    if (d > 0.001) {
      // light march towards the sun for self-shadowing
      vec2 ls = uSunDir.xz * 0.012 + vec2(0.0001);
      float sh = cloudDensity(p + ls, uCover) * 0.6 + cloudDensity(p + ls * 2.2, uCover) * 0.4;
      float lightT = exp(-sh * 2.6 * (0.6 + uCloudDark));
      float phase = hg(sunMu, 0.55) * 3.5 + hg(sunMu, -0.2) * 0.8;
      float thick = smoothstep(0.0, 1.0, d);
      vec3 lit = uCloudSun * lightT * (0.35 + phase) * (1.0 - uCloudDark * 0.75);
      vec3 amb = uCloudAmbient * (1.0 - thick * 0.45) * (1.0 - uCloudDark * 0.5);
      // silver lining around the sun
      float edge = (1.0 - thick) * pow(max(sunMu, 0.0), 8.0) * 2.5;
      vec3 cc = amb + lit + uCloudSun * edge * lightT;
      cc += vec3(0.75, 0.82, 1.0) * uLightning * 3.0 * thick;
      float fade = smoothstep(0.0, 0.14, rd.y);
      float a = clamp(d * 1.15, 0.0, 1.0) * fade;
      // aerial perspective: distant clouds take the horizon haze colour
      vec3 haze = texture2D(uSkyTex, sbDirToEquirect(normalize(vec3(rd.x, 0.02, rd.z)))).rgb;
      cc = mix(cc, haze, (1.0 - fade) * 0.6 + smoothstep(0.3, 0.0, rd.y) * 0.35);
      col = mix(col, cc, a);
    }
    // cirrus
    if (uCloudDetail > 2.5 || uEnvPass > 0.5) {
      vec2 cp = rd.xz * t * vec2(0.045, 0.09) + uWind * uTime * 0.0006;
      float ci = texture2D(uNoiseTex, cp).g;
      ci = smoothstep(0.55, 0.95, ci) * smoothstep(0.0, 0.25, rd.y) * (0.35 + 0.65 * (1.0 - uCover));
      vec3 cc = uCloudSun * (0.6 + hg(sunMu, 0.6) * 2.0) + uCloudAmbient * 0.6;
      col = mix(col, cc, ci * 0.28);
    }
  }
  col += vec3(0.7, 0.78, 1.0) * uLightning * 0.6 * smoothstep(-0.1, 0.4, rd.y);
  gl_FragColor = vec4(max(col, 0.0), 1.0);
}
`;

export class Sky {
  readonly lut: THREE.WebGLRenderTarget;
  readonly dome: THREE.Mesh;
  readonly envDome: THREE.Mesh;
  private lutMat: THREE.ShaderMaterial;
  private lutScene = new THREE.Scene();
  private lutCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  readonly domeUniforms: Record<string, THREE.IUniform>;

  constructor(private renderer: THREE.WebGLRenderer, textures: TextureFactory) {
    this.lut = new THREE.WebGLRenderTarget(256, 128, {
      type: THREE.HalfFloatType,
      depthBuffer: false,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
    });
    this.lut.texture.colorSpace = THREE.LinearSRGBColorSpace;
    G.uSkyTex.value = this.lut.texture;

    this.lutMat = new THREE.ShaderMaterial({
      vertexShader: `varying vec2 vUv; void main(){ vUv = position.xy*0.5+0.5; gl_Position = vec4(position.xy,0.,1.); }`,
      fragmentShader: LUT_FRAG,
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uMoonDir: { value: new THREE.Vector3(0, -1, 0) },
        uSunI: { value: 22 },
        uMoonI: { value: 0 },
        uMie: { value: 21e-6 },
        uOvercast: { value: 0 },
        uOvercastColor: { value: new THREE.Color(0.5, 0.5, 0.55) },
        uNightColor: { value: new THREE.Color(0.002, 0.004, 0.012) },
      },
      depthTest: false,
      depthWrite: false,
    });
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    const q = new THREE.Mesh(tri, this.lutMat);
    q.frustumCulled = false;
    this.lutScene.add(q);

    const noise = textures.bake(
      'cloudNoise',
      /* glsl */ `
      vec4 bake(vec2 uv) {
        vec2 p = uv * 8.0;
        vec2 w = vec2(sbGFbmP(p + 1.7, vec2(8.0), 4), sbGFbmP(p + 9.2, vec2(8.0), 4));
        float a = sbFbmP(p + w * 0.9, vec2(8.0), 6);
        float b = 1.0 - sbVoronoiP(uv * 6.0, vec2(6.0), 1.0).x;
        float c = sbFbmP(uv * 32.0, vec2(32.0), 4);
        float d = sbVNoiseP(uv * 64.0, vec2(64.0));
        return vec4(a, b * 0.6 + a * 0.4, c, d);
      }`,
      512,
      { srgb: false, anisotropy: 1 },
    );

    this.domeUniforms = {
      uSkyTex: G.uSkyTex,
      uNoiseTex: { value: noise },
      uSunDir: G.uSunDir,
      uMoonDir: { value: new THREE.Vector3(0, -1, 0) },
      uSunColor: G.uSunColor,
      uMoonColor: { value: new THREE.Color(0.6, 0.65, 0.75) },
      uTime: G.uTime,
      uNight: G.uNight,
      uCover: { value: 0.35 },
      uCloudDark: { value: 0 },
      uCloudAmbient: { value: new THREE.Color(0.5, 0.6, 0.8) },
      uCloudSun: { value: new THREE.Color(1, 1, 1) },
      uWind: { value: new THREE.Vector2(1, 0.3) },
      uLightning: G.uLightning,
      uStarVis: { value: 0 },
      uSunVis: { value: 1 },
      uCloudDetail: { value: 3 },
      uEnvPass: { value: 0 },
    };
    const domeMat = new THREE.ShaderMaterial({
      vertexShader: DOME_VERT,
      fragmentShader: DOME_FRAG,
      uniforms: this.domeUniforms,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: true,
      depthFunc: THREE.LessEqualDepth,
    });
    const geo = new THREE.SphereGeometry(1000, 48, 24);
    this.dome = new THREE.Mesh(geo, domeMat);
    this.dome.frustumCulled = false;
    // Drawn after opaque geometry so only visible sky pixels are shaded.
    this.dome.renderOrder = 900;
    this.dome.onBeforeRender = (_r, _s, cam) => {
      this.dome.position.copy(cam.position);
      this.dome.updateMatrixWorld();
    };

    const envMat = new THREE.ShaderMaterial({
      vertexShader: DOME_VERT,
      fragmentShader: DOME_FRAG,
      uniforms: { ...this.domeUniforms, uEnvPass: { value: 1 }, uCloudDetail: { value: 1 } },
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
    });
    this.envDome = new THREE.Mesh(geo, envMat);
    this.envDome.frustumCulled = false;
    this.envDome.renderOrder = -1;
  }

  setLUTParams(p: {
    sunDir: THREE.Vector3;
    moonDir: THREE.Vector3;
    sunI: number;
    moonI: number;
    mie: number;
    overcast: number;
    overcastColor: THREE.Color;
    nightColor: THREE.Color;
  }) {
    const u = this.lutMat.uniforms;
    u.uSunDir.value.copy(p.sunDir);
    u.uMoonDir.value.copy(p.moonDir);
    u.uSunI.value = p.sunI;
    u.uMoonI.value = p.moonI;
    u.uMie.value = p.mie;
    u.uOvercast.value = p.overcast;
    u.uOvercastColor.value.copy(p.overcastColor);
    u.uNightColor.value.copy(p.nightColor);
    this.domeUniforms.uMoonDir.value.copy(p.moonDir);
  }

  renderLUT() {
    const prev = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.lut);
    this.renderer.render(this.lutScene, this.lutCam);
    this.renderer.setRenderTarget(prev);
  }
}
