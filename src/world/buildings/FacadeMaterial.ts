import * as THREE from 'three';
import { G, patchMaterial } from '../../render/Globals';
import type { PBRTextures } from '../../render/TextureFactory';

// The facade shader turns flat walls into detailed architecture:
//  - punched windows, ribbon windows, curtain walls and storefronts
//  - parallax window recesses with lit reveals and sills
//  - interior mapping: every window looks into a furnished 3D room
//  - day/night: rooms light up individually, TVs flicker, shops glow
//  - weathering: rain streaks under sills, splash-zone grime
//  - distance LOD that preserves the lit-window pattern without shimmer
//
// Per-vertex inputs (see BuildingGen):
//  color      wall colour (linear)
//  aFacadeA   (style, seed, floorH, bayW)
//  aFacadeB   (winW, winH, groundH, topH)
//  aFacadeC   (frameType, glassType, litProb, blindsProb)
// uv: u = metres along wall, v = metres above building base.

export const FACADE_ATTRS = { aFacadeA: 4, aFacadeB: 4, aFacadeC: 4 };

export const STYLE = { PLAIN: 0, PUNCHED: 1, RIBBON: 2, CURTAIN: 3, STOREFRONT: 4, BALCONY: 5 } as const;

const PARS = /* glsl */ `
uniform sampler2D uStuccoMap;
uniform sampler2D uStuccoNrm;
uniform float uCityLights;
uniform float uNightF;
uniform float uTimeF;
uniform float uDayInt;
varying vec2 vFUv;
varying vec4 vFA;
varying vec4 vFB;
varying vec4 vFC;
varying vec3 vWN;

float fHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float fNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(fHash(i), fHash(i + vec2(1, 0)), u.x), mix(fHash(i + vec2(0, 1)), fHash(i + vec2(1, 1)), u.x), u.y);
}

vec3 fFrameCol(float i) {
  if (i < 0.5) return vec3(0.78, 0.78, 0.76);
  if (i < 1.5) return vec3(0.07, 0.055, 0.04);
  if (i < 2.5) return vec3(0.55, 0.57, 0.6);
  return vec3(0.025, 0.027, 0.03);
}
// glass: rgb tint, a = metalness (mirror coating)
vec4 fGlass(float i) {
  if (i < 0.5) return vec4(0.02, 0.025, 0.028, 0.0);
  if (i < 1.5) return vec4(0.05, 0.12, 0.2, 0.45);
  if (i < 2.5) return vec4(0.05, 0.16, 0.13, 0.4);
  if (i < 3.5) return vec4(0.2, 0.14, 0.07, 0.55);
  return vec4(0.32, 0.35, 0.38, 0.75);
}
vec3 fLightCol(float h) {
  if (h < 0.45) return vec3(1.0, 0.72, 0.42);
  if (h < 0.75) return vec3(1.0, 0.84, 0.62);
  if (h < 0.92) return vec3(0.85, 0.9, 1.0);
  return vec3(1.0, 0.55, 0.35);
}
vec3 fRoomWall(float h) {
  if (h < 0.3) return vec3(0.75, 0.7, 0.62);
  if (h < 0.5) return vec3(0.62, 0.66, 0.68);
  if (h < 0.7) return vec3(0.78, 0.62, 0.55);
  if (h < 0.85) return vec3(0.5, 0.58, 0.52);
  return vec3(0.85, 0.83, 0.8);
}

// Interior mapping. p: position on the facade inside the room cell (metres,
// x along wall, y up), rd: view ray in wall space (z into the building).
vec3 fInterior(vec2 p, vec3 rd, vec2 room, float depth, float seed, float lit, float lightH, float shop) {
  vec3 ro = vec3(p, 0.0);
  // guard against axis-parallel rays (exactly horizontal view rays at eye height)
  float rx = rd.x >= 0.0 ? max(rd.x, 1e-4) : min(rd.x, -1e-4);
  float ry = rd.y >= 0.0 ? max(rd.y, 1e-4) : min(rd.y, -1e-4);
  float tx = (rx > 0.0 ? (room.x - p.x) : -p.x) / rx;
  float ty = (ry > 0.0 ? (room.y - p.y) : -p.y) / ry;
  float tz = depth / max(rd.z, 1e-3);
  float t = max(min(min(tx, ty), tz), 0.0);
  vec3 h = ro + rd * t;
  vec3 wallC = fRoomWall(fHash(vec2(seed, 3.1)));
  vec3 floorC = mix(vec3(0.32, 0.2, 0.12), vec3(0.6, 0.58, 0.55), step(0.5, fHash(vec2(seed, 7.7))));
  vec3 c;
  float shade = 1.0;
  if (t == tz) {
    c = wallC;
    // furniture silhouettes on the back wall
    float lay = fHash(vec2(seed, 11.3));
    vec2 bp = h.xy / room;
    if (lay < 0.4) {
      if (bp.y < 0.3 && bp.x > 0.15 && bp.x < 0.75) c = mix(vec3(0.25, 0.22, 0.2), vec3(0.45, 0.3, 0.25), fHash(vec2(seed, 2.0)));
      if (bp.y > 0.45 && bp.y < 0.7 && bp.x > 0.3 && bp.x < 0.55) c = vec3(0.15, 0.13, 0.12) + fHash(vec2(seed, 5.0)) * 0.3;
    } else if (lay < 0.7) {
      if (bp.x > 0.6 && bp.x < 0.9 && bp.y < 0.85) c = vec3(0.35, 0.25, 0.18);
      if (bp.x < 0.4 && bp.y < 0.42) c = vec3(0.6, 0.6, 0.62);
    } else if (shop > 0.5) {
      // shelves
      float sh = step(0.85, fract(bp.y * 4.0));
      c = mix(vec3(0.55, 0.5, 0.45), vec3(0.2), sh);
      c *= 0.7 + 0.6 * fHash(floor(bp * vec2(9.0, 4.0)) + seed);
    }
    shade = 0.75;
  } else if (t == ty) {
    if (rd.y < 0.0) { c = floorC; shade = 0.55; }
    else {
      c = vec3(0.85);
      shade = 0.9;
      float lampD = length(h.xz - vec2(room.x * 0.5, depth * 0.45));
      c += lit * smoothstep(0.35, 0.1, lampD) * 6.0;
    }
  } else {
    c = wallC * 0.85;
    shade = 0.65;
  }
  float fall = exp(-clamp(h.z, 0.0, 20.0) * 0.18);
  vec3 lightC = fLightCol(lightH);
  vec3 dayL = vec3(uDayInt) * (0.25 + 0.5 * fall);
  vec3 nightL = lit * lightC * (1.6 + 1.6 * (1.0 - abs(h.y / room.y - 0.85))) * (0.55 + 0.45 * fall);
  nightL *= 1.0 + shop * 1.5;
  vec3 col = c * shade * (dayL + nightL);
  return col;
}

struct FacadeOut {
  vec3 albedo;
  float rough;
  float metal;
  vec3 emis;
  vec3 nOff;   // tangent-space normal offset (x along wall, y up)
  float glass; // 1 = glass surface
};

FacadeOut fEval(vec2 uv, vec3 wallCol, vec3 rdW, vec3 T, vec3 N, float lod) {
  FacadeOut o;
  float style = floor(vFA.x + 0.5);
  float seed = vFA.y;
  float floorH = vFA.z;
  float bayW = vFA.w;
  float winW = vFB.x;
  float winH = vFB.y;
  float groundH = vFB.z;
  float topH = vFB.w;
  float frameT = vFC.x;
  vec4 glass = fGlass(vFC.y);
  float litProb = vFC.z;
  float blindP = vFC.w;

  // --- base wall: stucco texture, grime, splash zone ---
  vec2 suv = uv * 0.25;
  float st = texture2D(uStuccoMap, suv).r;
  vec3 stN = texture2D(uStuccoNrm, suv).xyz * 2.0 - 1.0;
  vec3 alb = wallCol * (0.55 + 0.55 * st);
  float grime = fNoise(vec2(uv.x * 0.9, uv.y * 0.08) + seed * 50.0) * fNoise(uv * 0.35 + seed * 13.0);
  alb *= 1.0 - 0.22 * grime * smoothstep(0.0, 0.6, (topH - uv.y) / max(topH, 1.0));
  alb *= mix(0.72, 1.0, smoothstep(0.0, 0.9, uv.y));
  // roofline stain
  alb *= 1.0 - 0.18 * smoothstep(1.2, 0.0, topH - uv.y) * step(uv.y, topH + 0.01);
  o.albedo = alb;
  o.rough = 0.88;
  o.metal = 0.0;
  o.emis = vec3(0.0);
  o.nOff = vec3(stN.xy * 0.6, 0.0);
  o.glass = 0.0;
  if (style < 0.5) return o;

  vec3 rdL = vec3(dot(rdW, T), rdW.y, -dot(rdW, N));
  float lightsOn = uCityLights;

  // --- ground floor storefronts ---
  if (uv.y < groundH && groundH > 0.5) {
    float pw = 2.4;
    float cellX = floor(uv.x / pw);
    float lx = fract(uv.x / pw) * pw;
    float sy0 = 0.35, sy1 = groundH - 0.75;
    float mull = step(lx, 0.07) + step(pw - 0.07, lx);
    float inGlass = step(sy0, uv.y) * step(uv.y, sy1);
    float shopSeed = fHash(vec2(floor(uv.x / 9.0), seed * 91.0));
    if (inGlass > 0.5 && mull < 0.5) {
      float closed = step(0.82, shopSeed) * lightsOn;
      vec2 rp = vec2(lx, uv.y);
      vec3 inr = fInterior(rp, normalize(rdL), vec2(pw, groundH), 7.0, shopSeed * 37.0 + cellX * 0.01, 1.0, fHash(vec2(shopSeed, 1.0)), 1.0);
      float lit = mix(0.25, 1.0, step(0.15, shopSeed));
      vec3 shopE = inr * lit * (0.6 + 1.4 * lightsOn) * (1.0 - closed);
      // roll-down shutter on closed shops at night
      vec3 shutter = vec3(0.45, 0.46, 0.47) * (0.75 + 0.25 * step(0.5, fract(uv.y * 8.0)));
      o.albedo = mix(vec3(0.02, 0.025, 0.03), shutter, closed);
      o.rough = mix(0.04, 0.5, closed);
      o.metal = closed * 0.7;
      float fres = pow(1.0 - clamp(-rdL.z, 0.0, 1.0), 4.0);
      o.emis = shopE * (1.0 - fres * 0.6);
      o.glass = 1.0 - closed;
      o.nOff = vec3(0.0);
      return o;
    }
    // frames & sign band
    vec3 fc = fFrameCol(frameT);
    if (uv.y > sy1 && uv.y < groundH - 0.05) {
      // sign / fascia band
      vec3 band = mix(wallCol * 0.9, fc, 0.3);
      o.albedo = band;
      o.nOff = vec3(0.0, 0.3, 0.0) * step(groundH - 0.2, uv.y);
      return o;
    }
    if (mull > 0.5 || uv.y < sy0) {
      o.albedo = uv.y < sy0 ? wallCol * 0.5 : fc;
      o.rough = 0.35;
      o.metal = uv.y < sy0 ? 0.0 : 0.6;
      return o;
    }
  }
  if (uv.y > topH) return o;

  float fy = uv.y - groundH;
  if (fy < 0.0) return o;
  float floorI = floor(fy / floorH);
  float ly = fy - floorI * floorH;
  float cellI = floor(uv.x / bayW);
  float lx = uv.x - cellI * bayW;
  vec2 cellId = vec2(cellI, floorI) + seed * 173.0;
  float h1 = fHash(cellId);
  float h2 = fHash(cellId + 17.3);
  // lit status (rooms switch on at slightly different times)
  float clusterH = fHash(vec2(floor(cellI / 3.0), floorI) + seed * 59.0);
  float litTh = litProb * smoothstep(0.0, 1.0, lightsOn * (0.7 + 0.6 * clusterH));
  float lit = step(h1, litTh);
  float lightH = fHash(cellId + 5.1);

  // window rectangle within the bay
  float wx0, wx1, wy0, wy1;
  if (style > 2.5 && style < 3.5) {
    // curtain wall: glass everywhere except spandrel band
    wx0 = 0.0; wx1 = bayW; wy0 = 0.0; wy1 = floorH;
  } else if (style > 1.5 && style < 2.5) {
    // ribbon: continuous band
    wx0 = 0.0; wx1 = bayW;
    wy0 = (floorH - winH) * 0.55; wy1 = wy0 + winH;
  } else {
    wx0 = (bayW - winW) * 0.5; wx1 = wx0 + winW;
    wy0 = (floorH - winH) * 0.6; wy1 = wy0 + winH;
  }

  float inWin = step(wx0, lx) * step(lx, wx1) * step(wy0, ly) * step(ly, wy1);

  // --- LOD: averaged appearance when windows are a few pixels wide ---
  float glassFrac = ((wx1 - wx0) * (wy1 - wy0)) / (bayW * floorH);
  if (lod > 0.99) {
    vec3 gA = glass.rgb + 0.02;
    o.albedo = mix(o.albedo, gA, glassFrac * (style > 2.5 && style < 3.5 ? 0.85 : 1.0));
    o.rough = mix(0.85, 0.1, glassFrac);
    o.metal = glass.a * glassFrac;
    o.emis = lit * fLightCol(lightH) * 1.6 * glassFrac * lightsOn;
    o.nOff = vec3(0.0);
    o.glass = glassFrac;
    return o;
  }

  vec3 fc = fFrameCol(frameT);
  if (style > 2.5 && style < 3.5) {
    // curtain wall
    float spandrel = step(floorH - 0.95, ly);
    float mullX = step(lx, 0.045) + step(bayW - 0.045, lx);
    float mullY = step(ly, 0.05) + step(floorH - 0.05, ly) + step(abs(ly - (floorH - 0.95)), 0.03);
    if (mullX + mullY > 0.5) {
      o.albedo = fc; o.rough = 0.3; o.metal = 0.7;
      o.nOff = vec3((mullX > 0.5 ? (lx < 0.1 ? 0.6 : -0.6) : 0.0), (mullY > 0.5 ? 0.4 : 0.0), 0.0);
      return o;
    }
    // slight panel waviness gives realistic broken reflections
    vec2 pw = vec2(fNoise(vec2(cellI, floorI) * 3.1 + seed), fNoise(vec2(cellI, floorI) * 2.3 + 7.0 + seed)) - 0.5;
    o.nOff = vec3(pw * 0.06, 0.0);
    o.albedo = glass.rgb * (1.0 - spandrel * 0.3);
    o.rough = 0.035 + spandrel * 0.05;
    o.metal = glass.a + spandrel * 0.15;
    o.glass = 1.0;
    if (spandrel < 0.5) {
      vec3 inr = fInterior(vec2(lx, ly), normalize(rdL), vec2(bayW, floorH), 8.0, h2 * 91.0, lit, lightH, 0.0);
      float fres = pow(1.0 - clamp(rdL.z, 0.0, 1.0), 3.0);
      o.emis = inr * (1.0 - glass.a * 0.8) * (1.0 - fres);
      // blinds
      float bl = step(fHash(cellId + 9.0), blindP) * fHash(cellId + 3.0);
      if (ly > floorH - 0.95 - bl * (floorH - 1.0)) {
        float slat = 0.8 + 0.2 * step(0.5, fract(ly * 22.0));
        o.emis = (vec3(0.6, 0.58, 0.55) * slat) * (uDayInt * 0.4 + lit * fLightCol(lightH) * 1.4) * (1.0 - glass.a * 0.7);
      }
    }
    return o;
  }

  // --- punched / ribbon windows with recess parallax ---
  float recess = style > 1.5 && style < 2.5 ? 0.08 : 0.16;
  float frameW = 0.06;
  // sill & lintel detailing around the opening (punched only)
  if (inWin < 0.5) {
    if (style < 1.5) {
      float sill = step(wx0 - 0.1, lx) * step(lx, wx1 + 0.1) * step(wy0 - 0.09, ly) * step(ly, wy0);
      if (sill > 0.5) {
        o.albedo = wallCol * 1.08;
        o.nOff = vec3(0.0, mix(-0.8, 0.7, (ly - (wy0 - 0.09)) / 0.09), 0.0);
        return o;
      }
      // shadow under the sill and rain streaks below windows
      float under = step(wx0 - 0.1, lx) * step(lx, wx1 + 0.1) * smoothstep(wy0 - 0.3, wy0 - 0.09, ly) * step(ly, wy0 - 0.09);
      float streak = step(wx0, lx) * step(lx, wx1) * smoothstep(wy0 - 0.09, wy0 - 1.6, ly) * step(ly, wy0) * fNoise(vec2(lx * 9.0, ly * 0.6) + cellId);
      o.albedo *= 1.0 - under * 0.35 - streak * 0.28;
      // lintel shadow
      float lint = step(wx0, lx) * step(lx, wx1) * smoothstep(wy1 + 0.12, wy1, ly) * step(wy1, ly);
      o.albedo *= 1.0 - lint * 0.25;
    } else {
      // ribbon: thin ledge line under the band
      float ledge = smoothstep(wy0 - 0.16, wy0 - 0.12, ly) * step(ly, wy0);
      o.albedo = mix(o.albedo, wallCol * 1.05, ledge);
      o.nOff = mix(o.nOff, vec3(0.0, 0.7, 0.0), ledge);
      float shadowB = smoothstep(wy0 - 0.45, wy0 - 0.16, ly) * step(ly, wy0 - 0.16);
      o.albedo *= 1.0 - shadowB * 0.25;
    }
    return o;
  }

  // inside the opening: ray to the recessed glass plane
  vec2 wp = vec2(lx - wx0, ly - wy0);
  vec2 wsize = vec2(wx1 - wx0, wy1 - wy0);
  vec2 off = rdL.xy / max(rdL.z, 0.15) * recess;
  vec2 gp = wp + off;
  if (gp.x < 0.0 || gp.y < 0.0 || gp.x > wsize.x || gp.y > wsize.y) {
    // reveal (side of the opening)
    float topRev = step(wsize.y, gp.y);
    float botRev = step(gp.y, 0.0);
    o.albedo = wallCol * (0.62 + botRev * 0.35 - topRev * 0.25);
    o.nOff = vec3(gp.x < 0.0 ? 0.9 : (gp.x > wsize.x ? -0.9 : 0.0), botRev * 0.9 - topRev * 0.9, 0.0);
    o.rough = 0.9;
    return o;
  }
  // frame and mullions
  float fx = min(gp.x, wsize.x - gp.x);
  float fy2 = min(gp.y, wsize.y - gp.y);
  float frame = step(min(fx, fy2), frameW);
  float mullionV = wsize.x > 1.4 ? step(abs(gp.x - wsize.x * 0.5), 0.025) : 0.0;
  float transom = style < 1.5 ? step(abs(gp.y - wsize.y * 0.72), 0.022) : 0.0;
  if (style > 1.5 && style < 2.5) mullionV = step(abs(gp.x - wsize.x * 0.5), bayW * 0.5) * step(min(gp.x, wsize.x - gp.x), 0.03);
  if (frame + mullionV + transom > 0.5) {
    o.albedo = fc;
    o.rough = 0.35;
    o.metal = frameT > 0.5 && frameT < 2.5 ? 0.6 : 0.0;
    o.nOff = vec3(fx < frameW ? (gp.x < wsize.x * 0.5 ? 0.5 : -0.5) : 0.0, fy2 < frameW ? (gp.y < wsize.y * 0.5 ? 0.5 : -0.5) : 0.0, 0.0);
    return o;
  }
  // glass + interior
  o.glass = 1.0;
  o.albedo = glass.rgb;
  o.rough = 0.04;
  o.metal = glass.a;
  vec2 roomP = vec2(clamp(gp.x + wx0, 0.01, bayW - 0.01), clamp(gp.y + wy0, 0.01, floorH - 0.01));
  vec3 inr = fInterior(roomP, normalize(rdL), vec2(bayW, floorH), 5.0, h2 * 77.0, lit, lightH, 0.0);
  // curtains / blinds
  float hasBlind = step(h2, blindP);
  float cover = hasBlind * (0.25 + 0.75 * fHash(cellId + 2.2));
  float fres = pow(1.0 - clamp(rdL.z, 0.0, 1.0), 4.0);
  if (gp.y > wsize.y * (1.0 - cover)) {
    float slat = 0.75 + 0.25 * step(0.4, fract(gp.y * 18.0));
    vec3 bc = mix(vec3(0.85, 0.82, 0.76), vec3(0.75, 0.55, 0.45), step(0.7, fHash(cellId + 4.0)));
    inr = bc * slat * (uDayInt * 0.5 + lit * fLightCol(lightH) * 1.3);
  }
  // TV flicker in some dark rooms
  float tv = (1.0 - lit) * step(0.93, h2) * lightsOn;
  inr += tv * vec3(0.35, 0.5, 0.9) * (0.5 + 0.5 * sin(uTimeF * 13.0 + h1 * 40.0) * sin(uTimeF * 5.3 + h2 * 9.0)) * 0.6;
  o.emis = inr * (1.0 - fres) * (1.0 - glass.a * 0.6);
  return o;
}
`;

export function createFacadeMaterial(stucco: PBRTextures, simple: boolean) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
  const uniforms = {
    uStuccoMap: { value: stucco.map },
    uStuccoNrm: { value: stucco.normalMap },
    uCityLights: G.uCityLights,
    uNightF: G.uNight,
    uTimeF: G.uTime,
    uDayInt: { value: 0.5 },
  };
  patchMaterial(mat, {
    wet: 'surface',
    key: 'facade' + (simple ? 's' : ''),
    custom: (s) => {
      Object.assign(s.uniforms, uniforms);
      s.vertexShader = s.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          attribute vec4 aFacadeA; attribute vec4 aFacadeB; attribute vec4 aFacadeC;
          varying vec2 vFUv; varying vec4 vFA; varying vec4 vFB; varying vec4 vFC; varying vec3 vWN;`,
        )
        .replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>
          vFUv = uv; vFA = aFacadeA; vFB = aFacadeB; vFC = aFacadeC;
          vWN = normalize(mat3(modelMatrix) * normal);`,
        );
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', `#include <common>\n${simple ? '#define FACADE_SIMPLE 1' : ''}\n${PARS}`)
        .replace(
          '#include <color_fragment>',
          `
          vec3 fN = normalize(vWN);
          vec3 fT = normalize(cross(fN, vec3(0.0, 1.0, 0.0)));
          vec3 fRd = normalize(vFogWorldPos - cameraPosition);
          vec2 fw = fwidth(vFUv);
          float fLod = smoothstep(0.1, 0.28, max(fw.x / max(vFA.w, 0.5), fw.y / max(vFA.z, 0.5)));
          #ifdef FACADE_SIMPLE
            fLod = max(fLod, step(0.03, fw.x / max(vFA.w, 0.5)));
          #endif
          FacadeOut fo;
          if (abs(fN.y) > 0.5) {
            // horizontal faces (caps / ledges) - plain stucco
            fo.albedo = vColor.rgb * (0.6 + 0.45 * texture2D(uStuccoMap, vFUv * 0.25).r);
            fo.rough = 0.9; fo.metal = 0.0; fo.emis = vec3(0.0); fo.nOff = vec3(0.0); fo.glass = 0.0;
          } else {
            fo = fEval(vFUv, vColor.rgb, fRd, fT, fN, fLod > 0.5 ? 1.0 : 0.0);
          }
          diffuseColor.rgb = fo.albedo;
          `,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `float roughnessFactor = fo.rough;`,
        )
        .replace('#include <metalnessmap_fragment>', `float metalnessFactor = fo.metal;`)
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          if (abs(fN.y) < 0.5) {
            vec3 offW = fT * fo.nOff.x + vec3(0.0, 1.0, 0.0) * fo.nOff.y;
            normal = normalize(normal + (viewMatrix * vec4(offW * 0.6, 0.0)).xyz);
          }`,
        )
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += fo.emis;');
    },
  });
  return { material: mat, uniforms };
}
