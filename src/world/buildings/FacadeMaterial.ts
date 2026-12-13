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
  vec3 nightL = lit * lightC * (1.0 + 1.0 * (1.0 - abs(h.y / room.y - 0.85))) * (0.55 + 0.45 * fall);
  nightL *= 1.0 + shop * 1.5;
  vec3 col = c * shade * (dayL + nightL);
  return col;
}


// ---------------------------------------------------------------------------
// Storefront interiors: one continuous room per shop unit, seen through the
// glass. Five kinds (fashion, cafe, market, gallery, bar) with a lit ceiling,
// furnished back wall, a mid-depth layer (racks / counter / shelving) and a
// front display layer (mannequins / tables / posters).
// p: point on the glass in shop space (x along unit, y up); rd: view ray in
// wall space (z into the building).
vec3 fShopCol(float h) {
  if (h < 0.2) return vec3(0.75, 0.12, 0.14);
  if (h < 0.35) return vec3(0.1, 0.2, 0.45);
  if (h < 0.5) return vec3(0.85, 0.82, 0.76);
  if (h < 0.62) return vec3(0.1, 0.1, 0.11);
  if (h < 0.74) return vec3(0.9, 0.55, 0.2);
  if (h < 0.86) return vec3(0.25, 0.5, 0.35);
  return vec3(0.8, 0.45, 0.6);
}
// pixel footprint (metres) at the glass and camera distance; set per fragment
float fPix = 0.01;
float fCamD = 10.0;
// 1 while a pattern of period P is resolved, fading to 0 (use its average)
float fDet(float P, float fp) { return smoothstep(0.6 * P, 0.2 * P, fp); }

// returns rgb radiance
vec3 fShop(vec2 p, vec3 rd, float W, float H, float kind, float s, float lightsOn) {
  float D = 6.5;
  float ceilH = H - 0.2;
  float rx = rd.x >= 0.0 ? max(rd.x, 1e-4) : min(rd.x, -1e-4);
  float ry = rd.y >= 0.0 ? max(rd.y, 1e-4) : min(rd.y, -1e-4);
  float rz = max(rd.z, 1e-3);
  float tx = (rx > 0.0 ? (W - p.x) : -p.x) / rx;
  float ty = (ry > 0.0 ? (ceilH - p.y) : -p.y) / ry;
  float tz = D / rz;
  float t = max(min(min(tx, ty), tz), 0.0);
  vec3 h = vec3(p, 0.0) + rd * t;
  float grow = (fCamD + t) / max(fCamD, 0.5);

  vec3 lightC = kind < 1.0 ? vec3(1.0, 0.9, 0.78) : kind < 2.0 ? vec3(1.0, 0.72, 0.45) : kind < 3.0 ? vec3(0.92, 0.97, 1.0) : kind < 4.0 ? vec3(1.0, 0.95, 0.88) : vec3(0.9, 0.5, 0.55);
  float level = kind < 1.0 ? 1.0 : kind < 2.0 ? 0.75 : kind < 3.0 ? 1.25 : kind < 4.0 ? 1.1 : 0.45;
  vec3 wallC = kind < 1.0 ? vec3(0.82, 0.8, 0.76) : kind < 2.0 ? vec3(0.42, 0.3, 0.22) : kind < 3.0 ? vec3(0.88, 0.89, 0.9) : kind < 4.0 ? vec3(0.92, 0.91, 0.9) : vec3(0.12, 0.1, 0.12);
  vec3 c;
  vec3 e = vec3(0.0);
  float shade = 1.0;
  if (t == ty && ry < 0.0) {
    // floor
    float fp = fPix * grow / max(abs(ry), 0.06);
    vec2 f = h.xz;
    if (kind < 1.0 || kind > 3.0) {
      vec3 pc = mix(vec3(0.45, 0.3, 0.2), vec3(0.32, 0.2, 0.13), step(0.5, fract(f.x * 5.0 + floor(f.y * 0.8) * 0.37)));
      c = mix(vec3(0.385, 0.25, 0.165), pc, fDet(0.2, fp));
    } else if (kind < 2.0) {
      vec3 pc = mix(vec3(0.75, 0.73, 0.7), vec3(0.15), mod(floor(f.x * 3.3) + floor(f.y * 3.3), 2.0));
      c = mix(vec3(0.45, 0.44, 0.42), pc, fDet(0.6, fp));
    } else c = vec3(0.6, 0.6, 0.58);
    shade = 0.8 - 0.25 * smoothstep(0.0, D, h.z);
  } else if (t == ty) {
    // ceiling with a grid of downlights
    float fp = fPix * grow / max(abs(ry), 0.06);
    c = kind > 3.5 ? vec3(0.08) : vec3(0.75);
    vec2 g = vec2((fract(h.x / 1.6) - 0.5) * 1.6, (fract(h.z / 1.4) - 0.5) * 1.4);
    float r = 0.075, rr = r + fp;
    float spot = smoothstep(rr, rr * 0.5, length(g)) * (r * r) / (rr * rr);
    float avgSpot = 3.14 * r * r / (1.6 * 1.4);
    e += lightC * 4.0 * mix(avgSpot, spot, fDet(1.4, fp));
    shade = 0.55;
  } else if (t == tz) {
    float fp = fPix * grow / rz;
    c = wallC;
    vec2 b = h.xy;
    if (kind < 1.0) {
      // fashion: rail of hanging clothes, shelf of folded items
      float item = fHash(vec2(floor(b.x / 0.11), s));
      float hang = step(1.0, b.y) * step(b.y, 1.75 - 0.25 * step(0.6, item));
      vec3 pc = mix(c, fShopCol(item) * 0.8, step(0.08, fract(b.x / 0.11)));
      c = mix(c, mix(vec3(0.42, 0.33, 0.33), pc, fDet(0.11, fp)), hang);
      float shelf = step(2.05, b.y) * step(b.y, 2.4);
      vec3 sc = fShopCol(fHash(vec2(floor(b.x / 0.35), s + 4.0))) * 0.7;
      c = mix(c, mix(vec3(0.38, 0.3, 0.3), sc, fDet(0.35, fp)), shelf);
    } else if (kind < 2.0) {
      // cafe: wood panelling, bottles on lit shelves, chalk menu board
      c = mix(c, vec3(0.2, 0.12, 0.08), step(b.y, 1.0));
      float shelves = step(1.25, b.y) * step(b.y, 1.95);
      float bottle = step(0.35, fract(b.x / 0.13)) * step(fract(b.y / 0.35), 0.75);
      vec3 bc = mix(c, fShopCol(fHash(vec2(floor(b.x / 0.13), floor(b.y / 0.35)))) * 0.6, bottle);
      c = mix(c, mix(vec3(0.3, 0.22, 0.17), bc, fDet(0.13, fp)), shelves);
      e += lightC * 0.6 * shelves * step(0.95, fract(b.y / 0.35)) * fDet(0.35, fp) + lightC * 0.03 * shelves;
      float board = step(abs(b.x - W * 0.5), 1.3) * step(2.1, b.y) * step(b.y, ceilH - 0.15);
      float txt = step(0.6, fHash(floor(vec2(b.x * 9.0, b.y * 6.0)))) * step(0.3, fract(b.y * 6.0));
      c = mix(c, vec3(0.05, 0.06, 0.05) + vec3(0.5) * mix(0.12, txt, fDet(0.17, fp)), board);
    } else if (kind < 3.0) {
      // market / pharmacy: full-height shelving with colourful packs
      float row = floor(b.y / 0.42);
      float w2 = 0.12 + 0.1 * fHash(vec2(row, s));
      float pack = fHash(vec2(floor(b.x / w2), row + s * 7.0));
      float inPack = step(0.06, fract(b.y / 0.42)) * step(b.y, 2.3) * step(0.2, b.y);
      vec3 pc = fShopCol(pack);
      c = mix(c * 0.6, mix(vec3(0.5, 0.4, 0.38), pc, fDet(w2, fp)), inPack * 0.85);
    } else if (kind < 4.0) {
      // gallery: framed pieces lit by spots
      float fx = fract(b.x / 2.2), fi = floor(b.x / 2.2);
      float art = step(0.2, fx) * step(fx, 0.8) * step(1.0, b.y) * step(b.y, 1.8 + 0.5 * fHash(vec2(fi, s)));
      vec3 ac = mix(fShopCol(fHash(vec2(fi, s + 1.0))), fShopCol(fHash(vec2(fi + 9.0, s))), step(0.5, fract(b.y * 1.3 + fx)));
      c = mix(c, ac, art);
      e += lightC * 0.5 * smoothstep(1.0, 0.0, length(vec2(fx - 0.5, (b.y - 1.6) * 0.5)) * 2.0) * c;
    } else {
      // bar: backlit bottles and a neon strip
      float shelves = step(1.2, b.y) * step(b.y, 2.2);
      float bottle = step(0.4, fract(b.x / 0.12)) * step(fract(b.y / 0.5), 0.7);
      vec3 bc = fShopCol(fHash(vec2(floor(b.x / 0.12), floor(b.y / 0.5))));
      vec3 be = bc * bottle * 0.9 + vec3(1.0, 0.75, 0.5) * (1.0 - bottle) * 0.25;
      e += shelves * mix(vec3(0.38, 0.3, 0.28), be, fDet(0.12, fp));
      float nw = 0.04 + fp;
      float neon = smoothstep(nw, 0.0, abs(b.y - 2.45)) * 0.04 / nw;
      e += (fHash(vec2(s, 3.0)) > 0.5 ? vec3(1.0, 0.1, 0.5) : vec3(0.1, 0.8, 1.0)) * neon * 3.0;
    }
    shade = 0.8;
  } else {
    c = wallC * 0.9;
    shade = 0.6;
  }
  float edge = min(min(h.x, W - h.x), min(h.y, ceilH - h.y));
  shade *= 0.7 + 0.3 * smoothstep(0.0, 0.8, edge);

  // mid layer: racks / counter / gondolas
  float zm = kind < 1.0 ? 2.6 : kind < 2.0 ? 3.4 : kind < 3.0 ? 2.4 : kind < 4.0 ? 3.0 : 2.8;
  float tm = zm / rz;
  if (tm < t) {
    vec2 m = p + rd.xy * tm;
    float fp = fPix * (fCamD + tm) / max(fCamD, 0.5) / rz;
    float a = 0.0;
    vec3 mc = vec3(0.0);
    if (kind < 1.0) {
      float cx = fract(m.x / 2.4);
      a = step(abs(cx - 0.5), 0.22) * step(0.45, m.y) * step(m.y, 1.35);
      vec3 pc = fShopCol(fHash(vec2(floor(m.x / 0.09), s + 2.0))) * 0.75 * (0.8 + 0.2 * step(0.15, fract(m.x / 0.09)));
      mc = mix(vec3(0.36, 0.28, 0.28), pc, fDet(0.09, fp));
    } else if (kind < 2.0) {
      a = step(m.y, 1.05) * step(0.6, m.x) * step(m.x, W - 1.5);
      mc = mix(vec3(0.3, 0.2, 0.14), vec3(0.85, 0.83, 0.8), step(0.98, m.y));
      float mach = step(abs(m.x - W * 0.4), 0.35) * step(1.05, m.y) * step(m.y, 1.5);
      a = max(a, mach);
      mc = mix(mc, vec3(0.6, 0.6, 0.62), mach);
    } else if (kind < 3.0) {
      float gx = fract(m.x / 2.2);
      a = step(abs(gx - 0.5), 0.36) * step(m.y, 1.55);
      float row = floor(m.y / 0.38);
      vec3 pc = mix(vec3(0.75), fShopCol(fHash(vec2(floor(m.x / 0.16), row + s))), step(0.07, fract(m.y / 0.38)) * 0.85);
      mc = mix(vec3(0.52, 0.45, 0.43), pc, fDet(0.16, fp));
    } else if (kind < 4.0) {
      float px = m.x - W * (0.3 + 0.4 * fHash(vec2(s, 8.0)));
      a = step(abs(px), 0.35) * step(m.y, 0.95);
      float sc = step(length(vec2(px, (m.y - 1.35) * 0.7)), 0.32) * step(0.95, m.y);
      a = max(a, sc);
      mc = mix(vec3(0.9), fShopCol(fHash(vec2(s, 5.0))), sc);
    } else {
      a = step(m.y, 1.1) * step(0.5, m.x) * step(m.x, W - 0.8);
      mc = vec3(0.06);
      e += a * smoothstep(0.15, 0.0, abs(m.y - 0.15)) * vec3(1.0, 0.3, 0.6) * 1.2;
    }
    if (a > 0.5) {
      c = mc;
      shade = 0.85;
      t = tm;
    }
  }
  // front display layer just behind the glass
  float tf = 0.75 / rz;
  if (tf < t) {
    vec2 f = p + rd.xy * tf;
    float a = 0.0;
    vec3 fc2 = vec3(0.0);
    if (kind < 1.0) {
      // mannequins on a low platform
      float mx = fract(f.x / 2.8) * 2.8 - 1.4;
      float body = step(abs(mx), 0.19 - 0.05 * step(f.y, 0.95)) * step(0.15, f.y) * step(f.y, 1.5);
      float legGap = step(abs(mx), 0.03) * step(f.y, 0.9);
      float head = step(length(vec2(mx, f.y - 1.65)), 0.11);
      a = max(body * (1.0 - legGap), head);
      fc2 = f.y > 1.55 ? vec3(0.85, 0.84, 0.82) : fShopCol(fHash(vec2(floor(f.x / 2.8), s + 6.0)));
      float plat = step(f.y, 0.15);
      a = max(a, plat);
      fc2 = mix(fc2, vec3(0.9), plat);
    } else if (kind < 2.0) {
      // cafe tables and chairs
      float tx2 = fract(f.x / 1.9) * 1.9 - 0.95;
      float top = step(abs(f.y - 0.74), 0.03) * step(abs(tx2), 0.38);
      float leg = step(abs(tx2), 0.03) * step(f.y, 0.74);
      float cd = abs(abs(tx2) - 0.62);
      float seat = step(cd, 0.2) * step(abs(f.y - 0.46), 0.03);
      float back = step(abs(cd - 0.18), 0.025) * step(f.y, 0.9);
      a = max(max(top, leg), max(seat, back));
      fc2 = vec3(0.12, 0.1, 0.09);
    } else if (kind < 3.0) {
      a = step(abs(fract(f.x / 3.3) - 0.5) * 3.3, 0.45) * step(f.y, 1.2);
      fc2 = fShopCol(fHash(vec2(floor(f.x / 3.3), s + 1.0)));
    }
    if (a > 0.5) {
      c = fc2;
      shade = 0.95;
      t = tf;
    }
  }
  float fall = exp(-t * 0.08);
  vec3 dayFill = vec3(uDayInt) * 0.16 * fall;
  // the camera opens up ~3x at night: scale shop lighting down so lit
  // interiors stay readable instead of blowing out to white
  vec3 L = lightC * level * mix(0.2, 0.12, lightsOn) + dayFill;
  return c * shade * L + e * mix(0.6, 0.38, lightsOn);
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
  // varyings carry tiny interpolation error; hashing would turn it into noise
  float seed = (floor(vFA.y * 4096.0) + 0.5) / 4096.0;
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
    // 9 m shop units separated by stucco pilasters
    float U = 9.0;
    float unitI = floor(uv.x / U);
    float ux = uv.x - unitI * U;
    float shopSeed = fHash(vec2(unitI, seed * 91.0));
    float kind = floor(fHash(vec2(shopSeed, 4.7)) * 5.0);
    float pil = 0.35;
    float sy0 = 0.45, sy1 = groundH - 0.75;
    float transom = min(2.65, sy1 - 0.45);
    // pane layout: 4 panes, one of them holds the door
    float gx = ux - pil;
    float GW = U - 2.0 * pil;
    float paneW = GW / 4.0;
    float paneI = floor(gx / paneW);
    float px = gx - paneI * paneW;
    float doorI = floor(fHash(vec2(shopSeed, 2.2)) * 4.0);
    float isDoorPane = step(abs(paneI - doorI), 0.1);
    float dx = abs(px - paneW * 0.5);
    float inDoor = isDoorPane * step(dx, 0.55) * step(uv.y, transom);
    float mw = 0.055;
    float mull = step(px, mw * 0.5) + step(paneW - mw * 0.5, px);
    mull += step(abs(uv.y - transom), 0.05);
    mull += isDoorPane * step(abs(dx - 0.55), 0.06) * step(uv.y, transom);
    float bottom = mix(sy0, 0.06, inDoor);
    float inGlass = step(bottom, uv.y) * step(uv.y, sy1) * step(0.0, gx) * step(gx, GW);
    vec3 fc = fFrameCol(mod(floor(frameT + 0.5) + floor(shopSeed * 3.0), 4.0));
    if (lod > 0.99 && gx > 0.0 && gx < GW && uv.y < sy1) {
      // distant: averaged glass + glow
      float closedF = step(0.82, shopSeed) * lightsOn;
      o.albedo = mix(vec3(0.03), fc, 0.12);
      o.rough = 0.15;
      o.metal = 0.0;
      o.emis = vec3(0.07, 0.062, 0.055) * (0.8 + 0.6 * lightsOn) * (1.0 - closedF);
      o.nOff = vec3(0.0);
      o.glass = 1.0;
      return o;
    }
    if (inGlass > 0.5 && mull < 0.5) {
      // push bar on the door
      if (inDoor > 0.5 && abs(uv.y - 1.05) < 0.025 && dx < 0.45) {
        o.albedo = vec3(0.6); o.rough = 0.25; o.metal = 1.0; o.nOff = vec3(0.0, 0.4, 0.0);
        return o;
      }
      float closed = step(0.82, shopSeed) * lightsOn;
      vec3 inr = fShop(vec2(gx, uv.y), normalize(rdL), GW, groundH, kind, shopSeed * 37.0, lightsOn);
      // roll-down shutter on closed shops at night
      vec3 shutter = vec3(0.45, 0.46, 0.47) * (0.75 + 0.25 * step(0.5, fract(uv.y * 8.0)));
      // frosted vinyl band on some shops
      float vinyl = step(0.7, fHash(vec2(shopSeed, 9.1))) * (1.0 - inDoor) *
        (step(abs(uv.y - 1.45), 0.1) * 0.35 + step(abs(abs(uv.y - 1.45) - 0.14), 0.012));
      o.albedo = mix(mix(vec3(0.02, 0.025, 0.03), vec3(0.75), vinyl * 0.6), shutter, closed);
      o.rough = mix(mix(0.03, 0.4, vinyl), 0.5, closed);
      o.metal = closed * 0.7;
      float fres = pow(1.0 - clamp(rdL.z, 0.0, 1.0), 4.0);
      o.emis = inr * (1.0 - fres * 0.85) * (1.0 - closed) * (1.0 - vinyl * 0.5);
      o.glass = 1.0 - closed;
      o.nOff = vec3(0.0);
      return o;
    }
    if (uv.y > sy1 && uv.y < groundH - 0.05 && gx > 0.0 && gx < GW) {
      // fascia band (signs are separate geometry)
      o.albedo = mix(wallCol * 0.9, fc, 0.35);
      o.nOff = vec3(0.0, 0.3, 0.0) * step(groundH - 0.2, uv.y);
      return o;
    }
    if (gx < 0.0 || gx > GW) {
      // pilaster with a darker plinth
      o.albedo = mix(wallCol * 0.85, wallCol * 0.45, step(uv.y, 0.35));
      o.nOff = vec3(sign(gx) * 0.35 * step(abs(abs(ux - U * 0.5) - (U * 0.5 - pil)), 0.04), 0.0, 0.0);
      return o;
    }
    if (uv.y < bottom) {
      // bulkhead: polished stone or tile
      float bt = fHash(vec2(shopSeed, 6.6));
      o.albedo = bt < 0.4 ? vec3(0.05, 0.05, 0.055) : bt < 0.7 ? vec3(0.55, 0.52, 0.48) : mix(wallCol, vec3(0.1), 0.4);
      o.rough = bt < 0.4 ? 0.15 : 0.45;
      o.nOff = vec3(0.0, 0.4, 0.0) * step(bottom - 0.04, uv.y);
      return o;
    }
    // mullions and door frame
    o.albedo = fc;
    o.rough = 0.35;
    o.metal = 0.6;
    o.nOff = vec3(0.0);
    return o;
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
    o.emis = lit * fLightCol(lightH) * 1.05 * glassFrac * lightsOn;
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
        o.emis = (vec3(0.6, 0.58, 0.55) * slat) * (uDayInt * 0.4 + lit * fLightCol(lightH) * 0.5) * (1.0 - glass.a * 0.7);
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
    inr = bc * slat * (uDayInt * 0.5 + lit * fLightCol(lightH) * 0.42);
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
          fPix = max(fw.x, fw.y);
          fCamD = length(vFogWorldPos - cameraPosition);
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
