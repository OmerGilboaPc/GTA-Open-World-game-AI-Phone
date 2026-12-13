import * as THREE from 'three';
import { CSM } from 'three/addons/csm/CSM.js';
import { G, repatchAll, setShadowSetup } from '../render/Globals';
import { Sky } from './Sky';
import type { TextureFactory } from '../render/TextureFactory';
import type { QualitySettings } from '../core/Quality';
import { clamp, lerp, smoothstep } from '../core/math';

export type WeatherKind = 'clear' | 'cloudy' | 'overcast' | 'rain' | 'storm';

interface WeatherParams {
  cover: number;
  overcast: number;
  cloudDark: number;
  fog: number;
  wet: number;
  rain: number;
  sunVis: number;
  mie: number;
}

const WEATHER: Record<WeatherKind, WeatherParams> = {
  clear: { cover: 0.32, overcast: 0, cloudDark: 0, fog: 1, wet: 0, rain: 0, sunVis: 1, mie: 21e-6 },
  cloudy: { cover: 0.58, overcast: 0.12, cloudDark: 0.15, fog: 1.3, wet: 0, rain: 0, sunVis: 0.85, mie: 26e-6 },
  overcast: { cover: 0.9, overcast: 0.7, cloudDark: 0.45, fog: 2.0, wet: 0.15, rain: 0, sunVis: 0.25, mie: 35e-6 },
  rain: { cover: 0.97, overcast: 0.85, cloudDark: 0.7, fog: 3.2, wet: 1, rain: 0.75, sunVis: 0.08, mie: 45e-6 },
  storm: { cover: 1, overcast: 0.93, cloudDark: 0.9, fog: 4.2, wet: 1, rain: 1, sunVis: 0.02, mie: 55e-6 },
};

const LAT = (25.8 * Math.PI) / 180;
const DECL = (17 * Math.PI) / 180;
const SOLAR_NOON = 13.25;

/** Kasten-Young relative air mass for a given elevation (radians). */
function airMass(el: number) {
  const deg = Math.max((el * 180) / Math.PI, -1.5);
  return 1 / (Math.sin(Math.max(el, -0.026)) + 0.50572 * Math.pow(deg + 6.07995, -1.6364));
}

export class Environment {
  readonly sky: Sky;
  csm!: CSM;
  readonly sunDir = new THREE.Vector3();
  readonly moonDir = new THREE.Vector3();
  readonly lightDir = new THREE.Vector3();
  /** Hours 0..24 */
  time = 16.6;
  /** Game minutes per real second. */
  timeScale = 1;
  paused = false;
  weather: WeatherKind = 'clear';
  private w: WeatherParams = { ...WEATHER.clear };
  readonly sunColor = new THREE.Color();
  sunElevation = 0;
  /** 0..1 how dark it is (drives exposure, city lights). */
  night = 0;
  exposure = 1;
  envScene = new THREE.Scene();
  private cubeRT: THREE.WebGLCubeRenderTarget;
  private cubeCam: THREE.CubeCamera;
  private pmrem: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private envTimer = 0;
  private lutTimer = 0;
  private envGround: THREE.Mesh;
  private envSkyline: THREE.InstancedMesh;
  private envSkylineMat: THREE.MeshBasicMaterial;
  private envSun: THREE.Mesh;
  hemiAmbient = new THREE.Color();
  private lightningTimer = 4;
  lightningFlash = 0;
  wind = new THREE.Vector2(1, 0.25);
  onLightning?: (distance: number) => void;

  constructor(
    private renderer: THREE.WebGLRenderer,
    private scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
    textures: TextureFactory,
    private quality: QualitySettings,
  ) {
    this.sky = new Sky(renderer, textures);
    scene.add(this.sky.dome);
    scene.fog = new THREE.FogExp2(0x000000, 0.001);

    // --- environment capture scene (sky + ground + distant skyline) ---
    this.envScene.add(this.sky.envDome);
    this.envGround = new THREE.Mesh(
      new THREE.CircleGeometry(3000, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x333333, depthWrite: true }),
    );
    this.envGround.position.y = -1.2;
    this.envScene.add(this.envGround);
    const skylineTex = textures.bake(
      'envWindows',
      /* glsl */ `
      vec4 bake(vec2 uv) {
        vec2 g = uv * vec2(16.0, 32.0);
        vec2 f = fract(g);
        float win = step(0.18, f.x) * step(f.x, 0.82) * step(0.25, f.y) * step(f.y, 0.8);
        float lit = step(0.62, sbHash12(floor(g) + 3.0));
        return vec4(win, lit * win, 0.0, 1.0);
      }`,
      256,
      { anisotropy: 1 },
    );
    this.envSkylineMat = new THREE.MeshBasicMaterial({ color: 0xffffff, map: skylineTex });
    this.envSkylineMat.onBeforeCompile = (s) => {
      s.uniforms.uNightK = { value: 0 };
      this.envSkylineMat.userData.shader = s;
      s.fragmentShader = s.fragmentShader
        .replace('void main() {', 'uniform float uNightK;\nvoid main() {')
        .replace(
          '#include <map_fragment>',
          `vec4 tx = texture2D(map, vMapUv);
           diffuseColor.rgb = diffuseColor.rgb * (1.0 - 0.45 * tx.r) + tx.g * vec3(1.0, 0.72, 0.42) * uNightK * 2.5 + tx.r * vec3(0.05,0.07,0.1) * (1.0 - uNightK);`,
        );
    };
    const boxGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const n = 90;
    this.envSkyline = new THREE.InstancedMesh(boxGeo, this.envSkylineMat, n);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + Math.sin(i * 12.9) * 0.05;
      // more mass to the west (downtown across the bay) and north
      const west = Math.max(0, -Math.cos(a));
      const r = 260 + ((i * 37) % 11) * 45;
      const h = 15 + Math.abs(Math.sin(i * 7.31)) * (60 + west * 140);
      const w = 25 + ((i * 13) % 5) * 10;
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), a);
      m.compose(new THREE.Vector3(Math.cos(a) * r, -1, Math.sin(a) * r), q, new THREE.Vector3(w, h, w));
      this.envSkyline.setMatrixAt(i, m);
      this.envSkyline.setColorAt(i, new THREE.Color().setHSL(0.08 + (i % 5) * 0.02, 0.1, 0.55 + (i % 3) * 0.1));
    }
    this.envScene.add(this.envSkyline);
    this.envSun = new THREE.Mesh(new THREE.SphereGeometry(40, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    this.envScene.add(this.envSun);

    this.cubeRT = new THREE.WebGLCubeRenderTarget(quality.envMapSize, {
      type: THREE.HalfFloatType,
      generateMipmaps: false,
    });
    this.cubeCam = new THREE.CubeCamera(0.5, 5000, this.cubeRT);
    this.pmrem = new THREE.PMREMGenerator(renderer);

    this.buildShadows();
    this.update(0, true);
  }

  buildShadows() {
    if (this.csm) {
      this.csm.remove();
      this.csm.dispose();
    }
    const q = this.quality;
    this.csm = new CSM({
      camera: this.camera,
      parent: this.scene,
      cascades: q.cascades,
      maxFar: q.shadowFar,
      mode: 'practical',
      shadowMapSize: q.shadowMapSize,
      lightDirection: new THREE.Vector3(-1, -1, -1).normalize(),
      lightIntensity: 3,
      lightNear: 1,
      lightFar: 1400,
      lightMargin: 200,
    });
    this.csm.fade = true;
    this.biasTuned = false;
    this.tuneShadowBias();
    setShadowSetup((mat) => this.csm.setupMaterial(mat));
    repatchAll();
  }

  /** Scale normal bias with each cascade's texel size to avoid acne. */
  tuneShadowBias() {
    for (const l of this.csm.lights) {
      const cam = l.shadow.camera;
      const texel = (cam.right - cam.left) / this.quality.shadowMapSize;
      l.shadow.bias = -0.0002;
      l.shadow.normalBias = Math.max(0.02, texel * 1.6);
      l.castShadow = true;
    }
  }

  setQuality(q: QualitySettings) {
    const rebuild = q.cascades !== this.quality.cascades || q.shadowMapSize !== this.quality.shadowMapSize || q.shadowFar !== this.quality.shadowFar;
    this.quality = q;
    if (rebuild) this.buildShadows();
    if (this.cubeRT.width !== q.envMapSize) {
      this.cubeRT.dispose();
      this.cubeRT = new THREE.WebGLCubeRenderTarget(q.envMapSize, { type: THREE.HalfFloatType, generateMipmaps: false });
      this.cubeCam = new THREE.CubeCamera(0.5, 5000, this.cubeRT);
    }
    this.sky.domeUniforms.uCloudDetail.value = q.cloudDetail;
    this.envTimer = 999;
  }

  setWeather(k: WeatherKind) {
    this.weather = k;
  }

  /** Solar position for the current time; returns elevation (radians). */
  private computeSun() {
    const H = ((this.time - SOLAR_NOON) / 24) * Math.PI * 2;
    const sinEl = Math.sin(LAT) * Math.sin(DECL) + Math.cos(LAT) * Math.cos(DECL) * Math.cos(H);
    const el = Math.asin(sinEl);
    const az = Math.atan2(-Math.sin(H), Math.tan(DECL) * Math.cos(LAT) - Math.sin(LAT) * Math.cos(H));
    // world: north = -Z, east = +X
    this.sunDir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();
    // Moon: roughly opposite, offset so it rides high over the ocean at night.
    const mH = H + Math.PI * 0.92;
    const mDecl = DECL - 0.25;
    const mSin = Math.sin(LAT) * Math.sin(mDecl) + Math.cos(LAT) * Math.cos(mDecl) * Math.cos(mH);
    const mEl = Math.asin(mSin);
    const mAz = Math.atan2(-Math.sin(mH), Math.tan(mDecl) * Math.cos(LAT) - Math.sin(LAT) * Math.cos(mH));
    this.moonDir.set(Math.sin(mAz) * Math.cos(mEl), Math.sin(mEl), -Math.cos(mAz) * Math.cos(mEl)).normalize();
    return el;
  }

  update(dt: number, force = false) {
    if (!this.paused) this.time = (this.time + (dt * this.timeScale) / 60 + 24) % 24;

    // ease weather parameters
    const target = WEATHER[this.weather];
    const k = force ? 1 : 1 - Math.exp(-dt * 0.12);
    for (const key of Object.keys(target) as (keyof WeatherParams)[]) {
      // wetness lags behind rain (puddles form and dry slowly)
      const kk = key === 'wet' ? (target.wet > this.w.wet ? k * 0.35 : k * 0.12) : k;
      this.w[key] = lerp(this.w[key], target[key], force ? 1 : kk);
    }

    const el = this.computeSun();
    this.sunElevation = el;
    const elDeg = (el * 180) / Math.PI;

    // sun colour from atmospheric transmittance
    const m = airMass(el);
    const tR = Math.exp(-m * (0.0464 + 0.0277 + 0.0017));
    const tG = Math.exp(-m * (0.108 + 0.0277 + 0.0049));
    const tB = Math.exp(-m * (0.265 + 0.0277 + 0.0002));
    const sunUp = smoothstep(-3.5, 1.5, elDeg);
    this.sunColor.setRGB(tR, tG, tB);
    const sunLum = Math.max(1e-4, 0.2126 * tR + 0.7152 * tG + 0.0722 * tB);
    G.uSunColor.value.copy(this.sunColor).multiplyScalar(sunUp * this.w.sunVis);

    this.night = 1 - smoothstep(-8, 6, elDeg);
    G.uNight.value = this.night;
    G.uCityLights.value = smoothstep(4, -4, elDeg) * 0.85 + 0.15 * smoothstep(0.3, 0.9, this.w.overcast);
    const moonUp = smoothstep(-2, 8, (Math.asin(this.moonDir.y) * 180) / Math.PI);

    // ---- directional light: sun by day, moon at night ----
    const sunIntensity = 4.6 * sunUp * this.w.sunVis * Math.min(1, sunLum * 1.35);
    const moonIntensity = 0.32 * moonUp * this.night * (0.3 + 0.7 * this.w.sunVis);
    const useSun = elDeg > -3;
    this.lightDir.copy(useSun ? this.sunDir : this.moonDir);
    if (this.lightDir.y < 0.06) {
      // keep the shadow direction above the horizon to avoid degenerate shadows
      this.lightDir.y = 0.06;
      this.lightDir.normalize();
    }
    G.uSunDir.value.copy(this.sunDir);
    const lightColor = useSun ? this.sunColor.clone().multiplyScalar(1 / Math.max(tR, tG, tB, 1e-4)) : new THREE.Color(0.55, 0.65, 0.95);
    const lightI = useSun ? sunIntensity : moonIntensity;

    // lightning
    this.lightningFlash = Math.max(0, this.lightningFlash - dt * 6);
    if (this.weather === 'storm' && this.w.rain > 0.8) {
      this.lightningTimer -= dt;
      if (this.lightningTimer <= 0) {
        this.lightningTimer = 3 + Math.random() * 9;
        this.lightningFlash = 1;
        this.onLightning?.(0.3 + Math.random() * 2);
      }
    }
    const flick = this.lightningFlash > 0 ? this.lightningFlash * (0.6 + 0.4 * Math.sin(performance.now() * 0.08)) : 0;
    G.uLightning.value = flick;

    this.csm.lightDirection.copy(this.lightDir).negate();
    for (const l of this.csm.lights) {
      l.color.copy(lightColor);
      l.intensity = lightI + flick * 2.5;
    }

    // ---- sky LUT ----
    const overcastL = (0.08 + 0.9 * smoothstep(-6, 30, elDeg)) * (1 - this.w.cloudDark * 0.55);
    const nightK = this.night;
    this.lutTimer -= dt;
    if (this.lutTimer <= 0 || force) {
      this.lutTimer = 0.25;
      this.sky.setLUTParams({
        sunDir: this.sunDir,
        moonDir: this.moonDir,
        sunI: 9.5,
        moonI: 0.0028 * moonUp,
        mie: this.w.mie,
        overcast: this.w.overcast,
        overcastColor: new THREE.Color(0.62, 0.66, 0.72).multiplyScalar(overcastL * 1.15),
        nightColor: new THREE.Color(0.0016, 0.0032, 0.009).multiplyScalar(1 + nightK),
      });
      this.sky.renderLUT();
    }

    // ---- clouds ----
    const du = this.sky.domeUniforms;
    du.uCover.value = this.w.cover;
    du.uCloudDark.value = this.w.cloudDark;
    du.uSunVis.value = this.w.sunVis;
    du.uStarVis.value = smoothstep(-4, -14, elDeg) * (1 - this.w.overcast);
    du.uWind.value.copy(this.wind);
    const cloudSun = this.sunColor.clone().multiplyScalar(sunUp * 9 * this.w.sunVis + 0.0);
    if (!useSun) cloudSun.setRGB(0.06, 0.07, 0.1).multiplyScalar(moonUp);
    du.uCloudSun.value.copy(cloudSun);
    // ambient for clouds: sky zenith-ish luminance
    const amb = new THREE.Color(0.35, 0.42, 0.55).multiplyScalar(0.05 + 1.6 * smoothstep(-8, 25, elDeg));
    amb.lerp(new THREE.Color(0.55, 0.58, 0.62).multiplyScalar(overcastL * 1.1), this.w.overcast);
    if (nightK > 0.5) amb.add(new THREE.Color(0.012, 0.016, 0.03));
    du.uCloudAmbient.value.copy(amb);

    // ---- fog ----
    const fogBase = 0.00045 * this.w.fog;
    G.uFogParams.value.set(fogBase, 0.018, 0, 0.995);
    G.uSunFogColor.value.copy(this.sunColor).multiplyScalar(sunUp * this.w.sunVis * 1.4 * (1 - this.w.overcast));
    G.uRain.value = this.w.rain;
    G.uWetness.value = this.w.wet;

    // ---- exposure: open up at night so the city stays readable ----
    const dayExp = 1.0;
    const nightExp = 3.2;
    this.exposure = lerp(dayExp, nightExp, this.night) * lerp(1, 1.35, this.w.overcast * (1 - this.night));

    // ---- environment capture ----
    this.envTimer -= dt;
    if (this.envTimer <= 0 || force) {
      this.envTimer = this.quality.tier === 'low' ? 4 : 2;
      this.captureEnvironment(lightColor, lightI, amb);
    }
    this.scene.environmentIntensity = 1.0;
  }

  private captureEnvironment(lightColor: THREE.Color, lightI: number, amb: THREE.Color) {
    // ground & skyline radiance approximations (unlit materials in the probe)
    const sunTerm = lightColor.clone().multiplyScalar((lightI * Math.max(this.lightDir.y, 0)) / Math.PI);
    // average bounce albedo of pale pavements, sand and stucco
    const ground = new THREE.Color(0.3, 0.27, 0.24).multiply(sunTerm.clone().add(amb.clone().multiplyScalar(0.8)));
    (this.envGround.material as THREE.MeshBasicMaterial).color.copy(ground);
    const facade = new THREE.Color(0.55, 0.5, 0.46).multiply(
      lightColor.clone().multiplyScalar(lightI * 0.18).add(amb.clone().multiplyScalar(0.9)),
    );
    this.envSkylineMat.color.copy(facade);
    const sh = this.envSkylineMat.userData.shader;
    if (sh) sh.uniforms.uNightK.value = G.uCityLights.value;
    this.envSun.visible = this.sunDir.y > -0.02 && this.w.sunVis > 0.2;
    this.envSun.position.copy(this.sunDir).multiplyScalar(2500);
    (this.envSun.material as THREE.MeshBasicMaterial).color.copy(G.uSunColor.value).multiplyScalar(30);

    this.cubeCam.position.set(0, 12, 0);
    this.cubeCam.update(this.renderer, this.envScene);
    this.envRT = this.pmrem.fromCubemap(this.cubeRT.texture, (this.envRT ?? null) as any);
    this.scene.environment = this.envRT.texture;
  }

  /** Must be called every frame after the camera moved. */
  updateShadows() {
    this.camera.updateMatrixWorld();
    this.csm.update();
    if (!this.biasTuned) {
      this.biasTuned = true;
      this.tuneShadowBias();
    }
  }
  private biasTuned = false;

  get rain() {
    return this.w.rain;
  }
  get wetness() {
    return this.w.wet;
  }
  get overcast() {
    return this.w.overcast;
  }
  get fogMul() {
    return this.w.fog;
  }

  timeString() {
    const h = Math.floor(this.time);
    const mm = Math.floor((this.time - h) * 60);
    return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  }
}

export const clamp01 = (v: number) => clamp(v, 0, 1);
