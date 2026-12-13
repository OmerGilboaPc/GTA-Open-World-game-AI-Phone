import * as THREE from 'three';
import { G, patchMaterial } from '../render/Globals';
import { mergeVertices, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MeshBuilder } from '../world/MeshBuilder';

// Procedural car bodies: a lofted body with superelliptic sections, wheel
// arches carved by raising the sill over each axle, a greenhouse that ramps
// up through windshield and rear window, plus lights, grille, mirrors and
// plates. Every vertex carries a part id so one shader renders paint, trim,
// chrome, glass and lights; per-instance colour = paint, per-instance light
// state drives head/brake/siren lights.

export const PART = { PAINT: 0, TRIM: 1, CHROME: 2, GLASS: 3, HEAD: 4, TAIL: 5, SIREN: 6, SIGN: 7, TIRE: 8 } as const;

export type CarType = 'sedan' | 'suv' | 'sports' | 'taxi' | 'police' | 'compact';

export interface CarSpec {
  type: CarType;
  L: number;
  W: number;
  belt: number;
  roof: number;
  /** cabin start/end along z (rear->front), windshield/rear window lengths */
  cab0: number;
  cab1: number;
  ws: number;
  rw: number;
  wheelbase: number;
  wheelR: number;
  track: number;
  sill: number;
  // physics
  mass: number;
  engine: number;
  topSpeed: number;
  grip: number;
}

export const CAR_SPECS: Record<CarType, CarSpec> = {
  sedan: { type: 'sedan', L: 4.78, W: 1.84, belt: 0.98, roof: 1.44, cab0: -1.55, cab1: 0.7, ws: 0.85, rw: 0.6, wheelbase: 2.8, wheelR: 0.34, track: 1.58, sill: 0.3, mass: 1500, engine: 9500, topSpeed: 46, grip: 1.0 },
  taxi: { type: 'taxi', L: 4.78, W: 1.84, belt: 0.98, roof: 1.44, cab0: -1.55, cab1: 0.7, ws: 0.85, rw: 0.6, wheelbase: 2.8, wheelR: 0.34, track: 1.58, sill: 0.3, mass: 1550, engine: 9000, topSpeed: 43, grip: 0.95 },
  police: { type: 'police', L: 4.95, W: 1.9, belt: 1.0, roof: 1.47, cab0: -1.6, cab1: 0.72, ws: 0.88, rw: 0.62, wheelbase: 2.92, wheelR: 0.35, track: 1.62, sill: 0.3, mass: 1750, engine: 13500, topSpeed: 55, grip: 1.08 },
  suv: { type: 'suv', L: 4.85, W: 1.95, belt: 1.15, roof: 1.8, cab0: -2.15, cab1: 0.78, ws: 0.75, rw: 0.18, wheelbase: 2.9, wheelR: 0.38, track: 1.66, sill: 0.42, mass: 2100, engine: 12000, topSpeed: 40, grip: 0.92 },
  sports: { type: 'sports', L: 4.5, W: 1.96, belt: 0.82, roof: 1.2, cab0: -1.05, cab1: 0.45, ws: 0.95, rw: 0.9, wheelbase: 2.65, wheelR: 0.34, track: 1.66, sill: 0.22, mass: 1350, engine: 17000, topSpeed: 64, grip: 1.25 },
  compact: { type: 'compact', L: 4.05, W: 1.76, belt: 0.98, roof: 1.48, cab0: -1.55, cab1: 0.45, ws: 0.8, rw: 0.35, wheelbase: 2.5, wheelR: 0.31, track: 1.5, sill: 0.3, mass: 1150, engine: 7000, topSpeed: 44, grip: 0.95 },
};

function smooth01(t: number) {
  t = Math.min(1, Math.max(0, t));
  return t * t * (3 - 2 * t);
}

export function buildCarGeometry(spec: CarSpec, lod: number): THREE.BufferGeometry {
  const b = new MeshBuilder({ aPart: 1 });
  const setPart = (p: number) => (b.attr.aPart[0] = p);
  const { L, W, belt, roof, cab0, cab1, ws, rw, wheelbase, wheelR, sill } = spec;
  const hw = W / 2;
  const stations = lod === 0 ? 44 : 20;
  const axF = wheelbase / 2 + (spec.type === 'sports' ? 0.05 : 0),
    axR = -wheelbase / 2;
  const archR = wheelR + 0.09;
  const zs: number[] = [];
  for (let i = 0; i <= stations; i++) {
    // cosine spacing gives more stations near the bumpers
    const t = i / stations;
    zs.push(-L / 2 + L * (0.5 - 0.5 * Math.cos(Math.PI * t)));
  }
  // section definition: returns half-section points (x>=0) from bottom centre up to top centre
  const NP = 11;
  const section = (z: number): { pts: [number, number][]; glassFrom: number; isCabin: boolean } => {
    const tz = (z + L / 2) / L; // 0 rear .. 1 front
    // plan-view rounding at the ends
    const endR = 0.55;
    const dF = L / 2 - z,
      dR = z + L / 2;
    const roundF = dF < endR ? Math.sqrt(Math.max(0, 1 - Math.pow((endR - dF) / endR, 2))) : 1;
    const roundR = dR < endR ? Math.sqrt(Math.max(0, 1 - Math.pow((endR - dR) / endR, 2))) : 1;
    const w = hw * (0.3 + 0.7 * Math.min(roundF, roundR)) * (0.97 + 0.03 * Math.sin(Math.PI * tz));
    // sill with wheel arches
    let yb = sill;
    for (const ax of [axF, axR]) {
      const d = Math.abs(z - ax);
      if (d < archR) yb = Math.max(yb, wheelR + Math.sqrt(archR * archR - d * d) - 0.02);
    }
    // nose / tail drop
    let yBelt = belt;
    if (dF < 1.1) yBelt -= (spec.type === 'sports' ? 0.18 : 0.1) * Math.pow(1 - dF / 1.1, 1.5);
    if (dR < 0.6) yBelt -= 0.06 * (1 - dR / 0.6);
    // bumper lip
    const yBot = Math.min(yb, sill + (dF < 0.25 || dR < 0.25 ? 0.06 : 0));
    // greenhouse height: windshield ramp, roof, rear window ramp
    let yr = yBelt + 0.04;
    let isCabin = false;
    if (z > cab0 && z < cab1) {
      isCabin = true;
      const up = smooth01((z - cab0) / Math.max(rw, 0.05));
      const down = smooth01((cab1 - z) / Math.max(ws, 0.05));
      yr = yBelt + (roof - yBelt) * Math.min(up, down);
    }
    const crown = isCabin ? 0.03 : 0.035;
    const gh = yr - yBelt;
    const gw = w * (isCabin ? 0.97 - 0.18 * smooth01(gh / 0.45) : 0.9);
    const pts: [number, number][] = [
      [0, yBot],
      [w * 0.86, yBot],
      [w * 0.97, yb + 0.06],
      [w, yb + (yBelt - yb) * 0.45],
      [w * 0.99, yBelt - 0.12],
      [w * 0.95, yBelt],
      [gw, yBelt + 0.03 + gh * 0.05],
      [gw * 0.95, yBelt + gh * 0.6],
      [gw * 0.86, yr - 0.02],
      [gw * 0.6, yr + crown * 0.6],
      [0, yr + crown],
    ];
    return { pts, glassFrom: 6, isCabin: isCabin && gh > 0.12 };
  };

  const secs = zs.map((z) => ({ z, ...section(z) }));
  const white: [number, number, number] = [1, 1, 1];
  // skin
  for (const side of [1, -1]) {
    for (let i = 0; i < stations; i++) {
      const A = secs[i],
        B = secs[i + 1];
      for (let k = 0; k < NP - 1; k++) {
        let part: number = PART.PAINT;
        let colr: [number, number, number] = white;
        if (k === 0 || k === 1) {
          part = PART.TRIM;
          colr = [0.035, 0.036, 0.04];
        }
        // greenhouse glass: side windows (k=6,7) and windshield / rear window (k>=8 on ramps)
        const cabin = A.isCabin && B.isCabin;
        if (cabin && (k === 6 || k === 7)) part = PART.GLASS;
        if (cabin && k >= 8) {
          const ramp = Math.abs(B.pts[10][1] - A.pts[10][1]) / Math.max(1e-3, Math.abs(B.z - A.z));
          if (ramp > 0.35) part = PART.GLASS;
        }
        // pillar trim between glass areas (B-pillar)
        if (part === PART.GLASS && k === 6 && Math.abs((A.z + B.z) / 2 - (cab0 + cab1) / 2 + 0.1) < 0.06) {
          part = PART.TRIM;
          colr = [0.03, 0.03, 0.035];
        }
        // police side stripe
        if (spec.type === 'police' && (k === 3 || k === 4) && Math.abs(A.z) < L * 0.36) colr = [0.08, 0.2, 0.6];
        if (spec.type === 'police' && k >= 8 && !cabin) colr = [0.05, 0.05, 0.06];
        setPart(part);
        b.setColor(colr);
        const a0 = A.pts[k],
          a1 = A.pts[k + 1],
          b0 = B.pts[k],
          b1 = B.pts[k + 1];
        const P = (p: [number, number], z: number): [number, number, number] => [p[0] * side, p[1], z];
        let q: [number, number, number][] = [P(a0, A.z), P(a1, A.z), P(b1, B.z), P(b0, B.z)];
        if (side < 0) q = [q[3], q[2], q[1], q[0]];
        b.quad(q, null, [
          [0, 0],
          [0, 1],
          [1, 1],
          [1, 0],
        ]);
      }
    }
  }
  // end caps (front & rear)
  for (const end of [0, stations]) {
    const S = secs[end];
    const front = end === stations;
    setPart(PART.PAINT);
    b.setColor(white);
    const n: [number, number, number] = [0, 0, front ? 1 : -1];
    const ring: [number, number][] = [...S.pts.map((p) => [p[0], p[1]] as [number, number]), ...S.pts.slice(1, -1).reverse().map((p) => [-p[0], p[1]] as [number, number])];
    const cy = (S.pts[0][1] + S.pts[NP - 1][1]) / 2;
    const c = b.vertex(0, cy, S.z, n[0], n[1], n[2], 0, 0);
    const idx = ring.map((p) => b.vertex(p[0], p[1], S.z, n[0], n[1], n[2], 0, 0));
    for (let i = 0; i < idx.length; i++) {
      const i0 = idx[i],
        i1 = idx[(i + 1) % idx.length];
      if (front) b.idx.push(c, i0, i1);
      else b.idx.push(c, i1, i0);
    }
  }
  // lights, grille, plates
  const zF = L / 2,
    zR = -L / 2;
  const hl = (x: number, y: number, z: number, w: number, h: number, part: number, facing: number, color: [number, number, number]) => {
    setPart(part);
    b.setColor(color);
    const zz = z + facing * 0.012;
    const q: [number, number, number][] = [
      [x - w / 2, y - h / 2, zz],
      [x + w / 2, y - h / 2, zz],
      [x + w / 2, y + h / 2, zz],
      [x - w / 2, y + h / 2, zz],
    ];
    b.quad(facing > 0 ? q : [q[1], q[0], q[3], q[2]], [0, 0, facing], [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ]);
  };
  const fs = secs[stations - 1];
  const capF = (y: number) => {
    // approximate front face z at a given height (end cap plane)
    void y;
    return zF;
  };
  const headY = fs.pts[4][1] - 0.04;
  const sportsy = spec.type === 'sports';
  for (const sx of [-1, 1]) {
    hl(sx * hw * 0.52, headY, capF(headY), sportsy ? 0.34 : 0.3, sportsy ? 0.08 : 0.13, PART.HEAD, 1, [0.92, 0.92, 0.9]);
    hl(sx * hw * 0.5, headY + 0.005, zR, sportsy ? 0.42 : 0.34, 0.12, PART.TAIL, -1, [0.7, 0.04, 0.03]);
  }
  // grille & lower intake
  hl(0, headY - 0.03, zF, hw * 0.62, 0.12, PART.TRIM, 1, [0.04, 0.04, 0.045]);
  hl(0, sill + 0.13, zF, hw * 1.1, 0.1, PART.TRIM, 1, [0.03, 0.03, 0.035]);
  // plates
  hl(0, sill + 0.22, zR, 0.52, 0.12, PART.TRIM, -1, [0.92, 0.92, 0.88]);
  hl(0, sill + 0.29, zF, 0.52, 0.12, PART.TRIM, 1, [0.92, 0.92, 0.88]);
  // mirrors
  if (lod === 0) {
    setPart(PART.PAINT);
    b.setColor(white);
    for (const sx of [-1, 1]) b.box(sx * (hw + 0.06), belt + 0.06, cab1 - ws * 0.95, 0.16, 0.12, 0.2);
  }
  // roof equipment
  if (spec.type === 'police') {
    setPart(PART.TRIM);
    b.setColor([0.05, 0.05, 0.06]);
    b.box(0, roof + 0.02, (cab0 + cab1) / 2 - 0.05, 1.3, 0.06, 0.3);
    setPart(PART.SIREN);
    b.setColor([1, 1, 1]);
    b.box(0, roof + 0.08, (cab0 + cab1) / 2 - 0.05, 1.24, 0.1, 0.26);
  }
  if (spec.type === 'taxi') {
    setPart(PART.SIGN);
    b.setColor([1.0, 0.85, 0.3]);
    b.box(0, roof + 0.02, (cab0 + cab1) / 2 - 0.1, 0.62, 0.2, 0.26);
  }
  // smooth the lofted skin but keep crisp creases (bumpers, glass edges)
  return mergeVertices(toCreasedNormals(b.build(), 0.62));
}

export function buildWheelGeometry(lod: number): THREE.BufferGeometry {
  // unit wheel (radius 1, width 1 along x); scaled per car
  const b = new MeshBuilder({ aPart: 1 });
  const seg = lod === 0 ? 18 : 10;
  // tyre: rounded profile revolved around X
  const prof: [number, number][] = [
    [-0.5, 0.68],
    [-0.5, 0.86],
    [-0.42, 0.98],
    [0, 1],
    [0.42, 0.98],
    [0.5, 0.86],
    [0.5, 0.68],
  ];
  b.attr.aPart[0] = PART.TIRE;
  b.setColor([0.035, 0.035, 0.038]);
  const base = b.vertexCount;
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    const c = Math.cos(a),
      s = Math.sin(a);
    for (let k = 0; k < prof.length; k++) {
      const [x, r] = prof[k];
      const nx = k === 0 ? -1 : k === prof.length - 1 ? 1 : x * 1.2;
      const nr = k === 0 || k === prof.length - 1 ? 0 : 1;
      const n = new THREE.Vector3(nx, c * nr, s * nr).normalize();
      b.vertex(x, c * r, s * r, n.x, n.y, n.z, i / seg, k / prof.length);
    }
  }
  const P = prof.length;
  for (let i = 0; i < seg; i++)
    for (let k = 0; k < P - 1; k++) {
      const a = base + i * P + k,
        c = a + P;
      b.idx.push(a, c, a + 1, a + 1, c, c + 1);
    }
  // rim: dish on the outer face (+x) with spokes
  b.attr.aPart[0] = PART.CHROME;
  b.setColor([0.75, 0.76, 0.78]);
  const rb = b.vertexCount;
  b.vertex(0.42, 0, 0, 1, 0, 0, 0, 0);
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    b.vertex(0.5, Math.cos(a) * 0.68, Math.sin(a) * 0.68, 1, 0, 0, 0, 0);
  }
  for (let i = 0; i < seg; i++) b.idx.push(rb, rb + 1 + i, rb + 2 + i);
  if (lod === 0) {
    b.setColor([0.12, 0.12, 0.13]);
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2 + 0.3;
      const m = new THREE.Matrix4().makeRotationX(a);
      b.setMatrix(m);
      // dark gaps between spokes suggest depth
      b.box(0.505, 0.18, 0, 0.004, 0.42, 0.22, { top: false });
      b.setMatrix(null);
    }
  }
  // inner face dark
  b.attr.aPart[0] = PART.TRIM;
  b.setColor([0.02, 0.02, 0.02]);
  const ib = b.vertexCount;
  b.vertex(-0.45, 0, 0, -1, 0, 0, 0, 0);
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    b.vertex(-0.5, Math.cos(a) * 0.7, Math.sin(a) * 0.7, -1, 0, 0, 0, 0);
  }
  for (let i = 0; i < seg; i++) b.idx.push(ib, ib + 2 + i, ib + 1 + i);
  return b.build();
}

/**
 * One material for every part of one car type: part id selects the BRDF,
 * instance data drives lights. Paint gets a clear coat, panel seams and door
 * handles; lamps get projector / LED detail. Seam positions come from the spec.
 */
export function createCarMaterial(spec: CarSpec | null = null): THREE.MeshPhysicalMaterial {
  const m = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.4, clearcoat: 1, clearcoatRoughness: 0.06 });
  // seam layout (object space, +z = front)
  const u = { hood: 99, trunk: -99, d0: 99, dB: 99, d2: 99, belt: 1, sill: 0.3, hw: 0.9 };
  const arch = new THREE.Vector4(99, 99, 0, 0);
  if (spec) {
    const hw = spec.W / 2;
    const axF = spec.wheelbase / 2 + (spec.type === 'sports' ? 0.05 : 0),
      axR = -spec.wheelbase / 2;
    const archR = spec.wheelR + 0.09;
    u.hood = spec.cab1 + spec.ws + 0.05;
    u.trunk = spec.type === 'suv' ? -99 : spec.cab0 - spec.rw - 0.04;
    u.d0 = Math.min(spec.cab1 + spec.ws - 0.12, axF - archR - 0.06);
    const twoDoor = spec.type === 'sports';
    u.dB = twoDoor ? (spec.cab0 + spec.cab1) / 2 - 0.3 : (spec.cab0 + spec.cab1) / 2 - 0.05;
    u.d2 = twoDoor ? 99 : Math.max(axR + archR * 0.55, spec.cab0 + 0.15);
    u.belt = spec.belt;
    u.sill = spec.sill;
    u.hw = hw;
    arch.set(axF, axR, archR, spec.wheelR);
  }
  const uniforms = {
    uSeamA: { value: new THREE.Vector4(u.hood, u.trunk, u.d0, u.dB) },
    uSeamB: { value: new THREE.Vector4(u.d2, u.belt, u.sill, u.hw) },
    uArch: { value: arch },
  };
  patchMaterial(m, {
    wet: 'surface',
    key: 'car',
    custom: (s) => {
      s.uniforms.uTimeC = G.uTime;
      Object.assign(s.uniforms, uniforms);
      s.vertexShader = s.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
           attribute float aPart;
           attribute vec4 iLights;
           varying float vPart;
           varying vec4 vLights;
           varying vec3 vLocal;
           varying vec2 vCUv;`,
        )
        .replace(
          '#include <color_vertex>',
          `#include <color_vertex>
           vPart = aPart;
           vLocal = position;
           vCUv = uv;
           #ifdef USE_INSTANCING
             vLights = iLights;
             #ifdef USE_INSTANCING_COLOR
               // only paint takes the instance colour
               vColor.xyz = aPart < 0.5 ? color.xyz * instanceColor.xyz : color.xyz;
             #endif
           #else
             vLights = vec4(0.0);
           #endif`,
        );
      s.fragmentShader = s.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           varying float vPart;
           varying vec4 vLights;
           varying vec3 vLocal;
           varying vec2 vCUv;
           uniform float uTimeC;
           uniform vec4 uSeamA;
           uniform vec4 uSeamB;
           uniform vec4 uArch;
           // anti-aliased thin line at coordinate c (metres)
           float sbLine(float c, float w) {
             float fw = max(fwidth(c), 1e-4);
             return 1.0 - smoothstep(w, w + fw * 1.2, abs(c));
           }`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           int sbP = int(vPart + 0.5);
           float sbSeam = 0.0;
           float sbHandle = 0.0;
           vec2 sbLampUV = vCUv;
           if (sbP == 0) {
             vec3 lp = vLocal;
             float side = smoothstep(uSeamB.w * 0.72, uSeamB.w * 0.86, abs(lp.x));
             float top = 1.0 - side;
             float doorY = step(uSeamB.z + 0.05, lp.y) * step(lp.y, uSeamB.y + 0.03);
             // keep door seams out of the wheel arches
             float archF = length(vec2(lp.z - uArch.x, lp.y - uArch.w));
             float archR = length(vec2(lp.z - uArch.y, lp.y - uArch.w));
             float outArch = step(uArch.z + 0.04, min(archF, archR));
             float sd = sbLine(lp.z - uSeamA.z, 0.004) + sbLine(lp.z - uSeamA.w, 0.004) + sbLine(lp.z - uSeamB.x, 0.004);
             sbSeam += sd * side * doorY * outArch;
             // door bottom edge
             float zLo = min(uSeamA.z, min(uSeamA.w, uSeamB.x)), zHi = uSeamA.z;
             float inDoors = step(min(uSeamB.x, uSeamA.w), lp.z) * step(lp.z, zHi);
             sbSeam += sbLine(lp.y - (uSeamB.z + 0.06), 0.004) * side * inDoors * outArch;
             // hood and boot lid
             sbSeam += (sbLine(lp.z - uSeamA.x, 0.004) + sbLine(lp.z - uSeamA.y, 0.004)) * top * step(uSeamB.y - 0.1, lp.y);
             sbSeam = clamp(sbSeam, 0.0, 1.0);
             // handles just ahead of each door's rear edge
             float hy = step(abs(lp.y - (uSeamB.y - 0.13)), 0.022);
             float h1 = step(abs(lp.z - (uSeamA.w + 0.24)), 0.09);
             float h2 = step(abs(lp.z - (uSeamB.x + 0.24)), 0.09) * step(uSeamB.x, 50.0);
             sbHandle = hy * max(h1, h2) * side;
             diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.75, 0.76, 0.78), sbHandle);
             diffuseColor.rgb *= 1.0 - 0.8 * sbSeam;
           }`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
           if (sbP == 0) roughnessFactor = mix(0.32, 0.6, sbSeam);
           else if (sbP == 1) roughnessFactor = 0.55;
           else if (sbP == 2) roughnessFactor = 0.12;
           else if (sbP == 3) roughnessFactor = 0.03;
           else if (sbP == 8) roughnessFactor = 0.85;
           else roughnessFactor = 0.2;`,
        )
        .replace(
          '#include <metalnessmap_fragment>',
          `#include <metalnessmap_fragment>
           if (sbP == 0) metalnessFactor = mix(0.35, 1.0, sbHandle);
           else if (sbP == 2) metalnessFactor = 1.0;
           else metalnessFactor = 0.0;
           if (sbP == 0 && sbHandle > 0.5) roughnessFactor = 0.15;
           if (sbP == 3) diffuseColor.rgb = vec3(0.012, 0.014, 0.018);
           // lamp housings: chrome reflector bowls around the emitters
           float sbLampCore = 0.0;
           if (sbP == 4) {
             vec2 q = vec2(fract(sbLampUV.x * 2.0) - 0.5, sbLampUV.y - 0.5) * vec2(1.15, 1.0);
             float r = length(q);
             sbLampCore = smoothstep(0.3, 0.2, r);
             float bowl = smoothstep(0.5, 0.42, r);
             diffuseColor.rgb = mix(vec3(0.02), vec3(0.85), bowl);
             metalnessFactor = bowl;
             roughnessFactor = mix(0.3, 0.08, bowl);
           } else if (sbP == 5) {
             // LED bar with segments over a dark red lens
             float bar = step(abs(sbLampUV.y - 0.5), 0.2);
             float seg = step(0.18, fract(sbLampUV.x * 7.0));
             sbLampCore = bar * seg;
             diffuseColor.rgb = vec3(0.25, 0.01, 0.01);
             roughnessFactor = 0.08;
           }`,
        )
        .replace(
          '#include <lights_physical_fragment>',
          `#include <lights_physical_fragment>
           #ifdef USE_CLEARCOAT
             material.clearcoat = sbP == 0 ? (1.0 - sbSeam) : (sbP == 3 || sbP == 4 || sbP == 5 ? 1.0 : 0.0);
           #endif`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
           if (sbP == 4) totalEmissiveRadiance += vec3(1.0, 0.95, 0.86) * (0.04 + vLights.x * 9.0) * (0.25 + 0.75 * sbLampCore) * (1.0 + sbLampCore);
           else if (sbP == 5) totalEmissiveRadiance += vec3(1.0, 0.05, 0.02) * ((0.02 + vLights.x * 1.6 + vLights.y * 7.0) * (0.2 + sbLampCore));
           else if (sbP == 6) {
             float ph = fract(uTimeC * 2.2 + vLights.w);
             vec3 rb = mix(vec3(1.0, 0.04, 0.04), vec3(0.05, 0.2, 1.0), step(0.5, ph));
             totalEmissiveRadiance += rb * vLights.z * 14.0 * step(0.15, fract(ph * 2.0)) + vec3(0.3) * (1.0 - vLights.z) * 0.2;
           }
           else if (sbP == 7) totalEmissiveRadiance += vec3(1.0, 0.8, 0.3) * (0.3 + vLights.x * 3.0);`,
        );
    },
  });
  return m;
}
