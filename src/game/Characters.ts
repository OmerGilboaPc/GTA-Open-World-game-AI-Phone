import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { patchMaterial } from '../render/Globals';

// Rigged characters (Mixamo rig) with a shared animation library. Variety
// comes from a shader that re-colours clothing hues per instance.

export type CharKind = 'civilian' | 'officer';

export interface CharacterAssets {
  templates: Record<CharKind, { hi: THREE.Object3D; lo: THREE.Object3D }>;
  clips: Record<string, THREE.AnimationClip>;
  /** the clips restricted to the bones of each kind's [hi, lo] skeleton */
  bound: Record<CharKind, [Record<string, THREE.AnimationClip>, Record<string, THREE.AnimationClip>]>;
}

const base = import.meta.env.BASE_URL;

export async function loadCharacterAssets(onProgress?: (f: number) => void): Promise<CharacterAssets> {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const files = ['civilian.glb', 'civilian_lod.glb', 'officer.glb', 'officer_lod.glb', 'anims.glb', 'anims_soldier.glb'];
  let done = 0;
  const res = await Promise.all(
    files.map((f) =>
      loader.loadAsync(`${base}models/${f}`).then((g) => {
        done++;
        onProgress?.(done / files.length);
        return g;
      }),
    ),
  );
  const [civ, civLo, off, offLo, anims, animsS] = res;
  const clips: Record<string, THREE.AnimationClip> = {};
  for (const c of [...anims.animations, ...animsS.animations]) clips[c.name] = c;
  // LOD meshes reuse the high-detail materials (their own textures were stripped)
  const shareMats = (hi: THREE.Object3D, lo: THREE.Object3D) => {
    const mats: THREE.Material[] = [];
    hi.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) mats.push((o as THREE.Mesh).material as THREE.Material);
    });
    let i = 0;
    lo.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).material = mats[Math.min(i++, mats.length - 1)];
    });
  };
  shareMats(civ.scene, civLo.scene);
  shareMats(off.scene, offLo.scene);
  // The civilian clips come from a rig with identity rest rotations; the
  // civilian model uses Mixamo's FBX bone rolls. Retarget in world space.
  const civClips = anims.animations.map((c) => retargetClip(c, anims.scene, civ.scene));
  for (const c of civClips) clips[c.name] = c;
  const bind = (root: THREE.Object3D) => {
    const names = new Set<string>();
    root.traverse((o) => names.add(o.name));
    const out: Record<string, THREE.AnimationClip> = {};
    for (const [k, c] of Object.entries(clips)) out[k] = new THREE.AnimationClip(c.name, c.duration, c.tracks.filter((t) => names.has(t.name.split('.')[0])));
    return out;
  };
  const bound: CharacterAssets['bound'] = {
    civilian: [bind(civ.scene), bind(civLo.scene)],
    officer: [bind(off.scene), bind(offLo.scene)],
  };
  return {
    templates: { civilian: { hi: civ.scene, lo: civLo.scene }, officer: { hi: off.scene, lo: offLo.scene } },
    clips,
    bound,
  };
}

/**
 * World-space retarget: every bone of `dst` gets the source bone's rotation
 * delta from its rest pose, applied on top of the destination rest pose.
 * The root (hips) translation is scaled by the ratio of hip heights.
 */
function retargetClip(clip: THREE.AnimationClip, src: THREE.Object3D, dst: THREE.Object3D, fps = 30): THREE.AnimationClip {
  src.updateMatrixWorld(true);
  dst.updateMatrixWorld(true);
  const srcByName = new Map<string, THREE.Object3D>();
  src.traverse((o) => srcByName.set(o.name, o));
  const bones: THREE.Object3D[] = [];
  dst.traverse((o) => {
    if ((o as THREE.Bone).isBone) bones.push(o);
  });
  const srcRest = new Map<THREE.Object3D, [THREE.Vector3, THREE.Quaternion, THREE.Vector3]>();
  src.traverse((o) => srcRest.set(o, [o.position.clone(), o.quaternion.clone(), o.scale.clone()]));
  const Ws0 = new Map<THREE.Object3D, THREE.Quaternion>();
  const Wt0 = new Map<THREE.Object3D, THREE.Quaternion>();
  for (const b of bones) {
    Wt0.set(b, b.getWorldQuaternion(new THREE.Quaternion()));
    const s = srcByName.get(b.name);
    if (s) Ws0.set(s, s.getWorldQuaternion(new THREE.Quaternion()));
  }
  const hipsD = bones[0];
  const hipsS = srcByName.get(hipsD.name);
  const Ps0 = hipsS ? hipsS.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(0, 1, 0);
  const Pt0 = hipsD.getWorldPosition(new THREE.Vector3());
  const ratio = Pt0.y / Math.max(Ps0.y, 1e-3);
  const parentInv = new THREE.Matrix4().copy(hipsD.parent!.matrixWorld).invert();
  const parentWq = hipsD.parent!.getWorldQuaternion(new THREE.Quaternion());

  const frames = Math.max(2, Math.round(clip.duration * fps) + 1);
  const times = new Float32Array(frames);
  const qv = bones.map(() => new Float32Array(frames * 4));
  const pv = new Float32Array(frames * 3);
  const mixer = new THREE.AnimationMixer(src);
  const action = mixer.clipAction(clip);
  action.play();
  const Wt = new Map<THREE.Object3D, THREE.Quaternion>();
  const tmp = new THREE.Quaternion();
  const ps = new THREE.Vector3();
  for (let f = 0; f < frames; f++) {
    const t = Math.min(clip.duration, f / fps);
    times[f] = t;
    // restore the rest pose so bones the clip does not animate stay put
    for (const [o, [p, q, sc]] of srcRest) {
      o.position.copy(p);
      o.quaternion.copy(q);
      o.scale.copy(sc);
    }
    mixer.setTime(t);
    src.updateMatrixWorld(true);
    bones.forEach((b, i) => {
      const parentW = b === hipsD ? parentWq : Wt.get(b.parent!) ?? b.parent!.getWorldQuaternion(new THREE.Quaternion());
      const s = srcByName.get(b.name);
      let w: THREE.Quaternion;
      if (s && Ws0.has(s)) {
        // delta = Ws(t) * Ws0^-1 ; Wt(t) = delta * Wt0
        s.getWorldQuaternion(tmp);
        w = tmp.clone().multiply(Ws0.get(s)!.clone().invert()).multiply(Wt0.get(b)!);
      } else {
        w = parentW.clone().multiply(b.quaternion);
      }
      Wt.set(b, w);
      const local = parentW.clone().invert().multiply(w);
      local.toArray(qv[i], f * 4);
    });
    if (hipsS) {
      hipsS.getWorldPosition(ps);
      ps.sub(Ps0).multiplyScalar(ratio).add(Pt0).applyMatrix4(parentInv);
      ps.toArray(pv, f * 3);
    }
  }
  action.stop();
  mixer.uncacheRoot(src);
  for (const [o, [p, q, sc]] of srcRest) {
    o.position.copy(p);
    o.quaternion.copy(q);
    o.scale.copy(sc);
  }
  const tracks: THREE.KeyframeTrack[] = bones.map((b, i) => new THREE.QuaternionKeyframeTrack(`${b.name}.quaternion`, times, qv[i]));
  if (hipsS) tracks.push(new THREE.VectorKeyframeTrack(`${hipsD.name}.position`, times, pv));
  return new THREE.AnimationClip(clip.name, clip.duration, tracks);
}

const RECOLOR = /* glsl */ `
vec3 sbRgb2Hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}
vec3 sbHsv2Rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * clamp(p - 1.0, 0.0, 1.0);
}
`;

/** Per-instance clothing recolour: target hue/sat for saturated cloth, tint for dark cloth. */
function makeVariantMaterial(src: THREE.Material, kind: CharKind, seed: number): THREE.Material {
  const m = (src as THREE.MeshStandardMaterial).clone();
  const rnd = (k: number) => {
    const x = Math.sin(seed * 12.9898 + k * 78.233) * 43758.5453;
    return x - Math.floor(x);
  };
  const hue = rnd(1);
  const sat = 0.25 + rnd(2) * 0.6;
  const val = 0.55 + rnd(3) * 0.6;
  const dark = new THREE.Color().setHSL(rnd(4), 0.2 + rnd(5) * 0.5, 0.12 + rnd(6) * 0.5);
  const skin = 0.75 + rnd(7) * 0.4;
  if (kind === 'officer') {
    // police uniform: navy / dark blue body, keep visor
    patchMaterial(m, {
      key: 'officer',
      custom: (s) => {
        s.fragmentShader = s.fragmentShader.replace(
          '#include <map_fragment>',
          `#include <map_fragment>
           {
             float l = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
             diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.05, 0.08, 0.18) * (0.6 + l * 1.6), 0.8);
           }`,
        );
      },
    });
    return m;
  }
  patchMaterial(m, {
    key: 'civ',
    custom: (s) => {
      s.uniforms.uVHue = { value: new THREE.Vector3(hue, sat, val) };
      s.uniforms.uVDark = { value: dark };
      s.uniforms.uVSkin = { value: skin };
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', `#include <common>\nuniform vec3 uVHue;\nuniform vec3 uVDark;\nuniform float uVSkin;\n${RECOLOR}`)
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
           {
             vec3 hsv = sbRgb2Hsv(diffuseColor.rgb);
             // saturated yellows/oranges (the pants) -> per-instance colour
             float cloth = smoothstep(0.35, 0.55, hsv.y) * step(0.07, hsv.x) * step(hsv.x, 0.2) * smoothstep(0.25, 0.5, hsv.z);
             vec3 nc = sbHsv2Rgb(vec3(uVHue.x, uVHue.y, clamp(hsv.z * uVHue.z, 0.0, 1.0)));
             diffuseColor.rgb = mix(diffuseColor.rgb, nc, cloth);
             // very dark low-saturation areas (top) -> tinted
             float darkc = smoothstep(0.22, 0.08, hsv.z) * smoothstep(0.45, 0.2, hsv.y);
             diffuseColor.rgb = mix(diffuseColor.rgb, uVDark * (0.5 + hsv.z * 3.0), darkc * 0.85);
             // skin tone variation (warm mid tones)
             float skinM = smoothstep(0.2, 0.35, hsv.y) * step(0.0, hsv.x) * step(hsv.x, 0.09) * smoothstep(0.3, 0.6, hsv.z) * (1.0 - cloth);
             diffuseColor.rgb *= mix(1.0, uVSkin, skinM);
           }`,
        );
    },
  });
  return m;
}

export class Character {
  readonly root = new THREE.Group();
  readonly mixer: THREE.AnimationMixer;
  private actions: Record<string, THREE.AnimationAction> = {};
  private current = '';
  private hi: THREE.Object3D;
  private lo: THREE.Object3D;
  private loMixer: THREE.AnimationMixer;
  private loActions: Record<string, THREE.AnimationAction> = {};
  /** 0 = full detail, 1 = LOD mesh */
  lod = 0;
  speed = 0;

  constructor(assets: CharacterAssets, readonly kind: CharKind, seed: number) {
    const t = assets.templates[kind];
    this.hi = SkeletonUtils.clone(t.hi);
    this.lo = SkeletonUtils.clone(t.lo);
    const matCache = new Map<THREE.Material, THREE.Material>();
    const setup = (o: THREE.Object3D) =>
      o.traverse((c) => {
        const m = c as THREE.SkinnedMesh;
        if (!m.isMesh) return;
        m.castShadow = true;
        m.receiveShadow = true;
        m.frustumCulled = false;
        const src = m.material as THREE.Material;
        let v = matCache.get(src);
        if (!v) {
          v = makeVariantMaterial(src, kind, seed);
          matCache.set(src, v);
        }
        m.material = v;
      });
    setup(this.hi);
    setup(this.lo);
    this.lo.visible = false;
    this.root.add(this.hi, this.lo);
    this.mixer = new THREE.AnimationMixer(this.hi);
    this.loMixer = new THREE.AnimationMixer(this.lo);
    const names = kind === 'officer' ? { idle: 'soldier_idle', walk: 'soldier_walk', run: 'soldier_run' } : { idle: 'idle', walk: 'walk', run: 'run' };
    for (const [k, clipName] of Object.entries(names)) {
      const [bh, bl] = assets.bound[kind];
      const clip = bh[clipName] ?? bh[k];
      if (!clip) continue;
      this.actions[k] = this.mixer.clipAction(clip);
      this.loActions[k] = this.loMixer.clipAction(bl[clipName] ?? bl[k] ?? clip);
    }
    for (const extra of ['agree', 'headShake']) {
      const clip = assets.bound[kind][0][extra];
      if (clip && kind === 'civilian') {
        this.actions[extra] = this.mixer.clipAction(clip);
        this.loActions[extra] = this.loMixer.clipAction(assets.bound[kind][1][extra] ?? clip);
      }
    }
    this.play('idle', 0);
    // desync crowds
    this.mixer.update(Math.random() * 3);
  }

  play(name: string, fade = 0.25) {
    if (name === this.current || !this.actions[name]) return;
    const prev = this.current;
    this.current = name;
    for (const [acts] of [[this.actions], [this.loActions]] as const) {
      const a = acts[name];
      a.reset().setEffectiveWeight(1).fadeIn(fade).play();
      if (prev && acts[prev]) acts[prev].fadeOut(fade);
    }
  }

  get state() {
    return this.current;
  }

  /** Blend locomotion from ground speed (m/s). */
  locomotion(speed: number) {
    this.speed = speed;
    if (speed < 0.15) this.play('idle');
    else if (speed < 2.6) this.play('walk');
    else this.play('run');
    const a = this.actions[this.current];
    const la = this.loActions[this.current];
    let ts = 1;
    if (this.current === 'walk') ts = THREE.MathUtils.clamp(speed / 1.45, 0.6, 1.6);
    else if (this.current === 'run') ts = THREE.MathUtils.clamp(speed / 5.2, 0.7, 1.5);
    if (a) a.timeScale = ts;
    if (la) la.timeScale = ts;
  }

  private shadow = true;
  /** Toggle sun-shadow casting (far characters use blob shadows instead). */
  setShadow(on: boolean) {
    if (on === this.shadow) return;
    this.shadow = on;
    for (const o of [this.hi, this.lo]) o.traverse((c) => ((c as THREE.Mesh).isMesh ? ((c as THREE.Mesh).castShadow = on) : null));
  }

  setLod(lod: number) {
    if (lod === this.lod) return;
    this.lod = lod;
    this.hi.visible = lod === 0;
    this.lo.visible = lod === 1;
  }

  update(dt: number) {
    if (this.lod === 0) this.mixer.update(dt);
    else this.loMixer.update(dt);
  }

  setVisible(v: boolean) {
    this.root.visible = v;
  }
}
