// Shared GLSL snippets: hashing, value/gradient noise (optionally periodic so
// baked textures tile seamlessly), fbm, voronoi and helpers.

export const GLSL_NOISE = /* glsl */ `
float sbHash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 sbHash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
float sbHash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}
// Periodic value noise: lattice wraps every 'per' cells.
float sbVNoiseP(vec2 p, vec2 per) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = sbHash12(mod(i, per));
  float b = sbHash12(mod(i + vec2(1.0, 0.0), per));
  float c = sbHash12(mod(i + vec2(0.0, 1.0), per));
  float d = sbHash12(mod(i + vec2(1.0, 1.0), per));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float sbVNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = sbHash12(i);
  float b = sbHash12(i + vec2(1.0, 0.0));
  float c = sbHash12(i + vec2(0.0, 1.0));
  float d = sbHash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
// Periodic gradient noise in [-1,1].
float sbGNoiseP(vec2 p, vec2 per) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 ga = sbHash22(mod(i, per)) * 2.0 - 1.0;
  vec2 gb = sbHash22(mod(i + vec2(1.0, 0.0), per)) * 2.0 - 1.0;
  vec2 gc = sbHash22(mod(i + vec2(0.0, 1.0), per)) * 2.0 - 1.0;
  vec2 gd = sbHash22(mod(i + vec2(1.0, 1.0), per)) * 2.0 - 1.0;
  float va = dot(ga, f);
  float vb = dot(gb, f - vec2(1.0, 0.0));
  float vc = dot(gc, f - vec2(0.0, 1.0));
  float vd = dot(gd, f - vec2(1.0, 1.0));
  return mix(mix(va, vb, u.x), mix(vc, vd, u.x), u.y) * 1.4;
}
float sbFbmP(vec2 p, vec2 per, int oct) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 8; i++) {
    if (i >= oct) break;
    s += a * sbVNoiseP(p, per);
    p *= 2.0; per *= 2.0; a *= 0.5;
  }
  return s;
}
float sbGFbmP(vec2 p, vec2 per, int oct) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 8; i++) {
    if (i >= oct) break;
    s += a * sbGNoiseP(p, per);
    p *= 2.0; per *= 2.0; a *= 0.5;
  }
  return s;
}
float sbFbm(vec2 p, int oct) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 8; i++) {
    if (i >= oct) break;
    s += a * sbVNoise(p);
    p = p * 2.02 + vec2(17.1, 9.3); a *= 0.5;
  }
  return s;
}
// Periodic voronoi: returns (F1 distance, F2 distance, cell id hash).
vec3 sbVoronoiP(vec2 p, vec2 per, float jitter) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float d1 = 8.0, d2 = 8.0; float id = 0.0;
  for (int y = -1; y <= 1; y++)
  for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y));
    vec2 cell = mod(i + g, per);
    vec2 o = sbHash22(cell) * jitter + (1.0 - jitter) * 0.5;
    vec2 r = g + o - f;
    float d = dot(r, r);
    if (d < d1) { d2 = d1; d1 = d; id = sbHash12(cell + 7.7); }
    else if (d < d2) { d2 = d; }
  }
  return vec3(sqrt(d1), sqrt(d2), id);
}
vec3 sbSaturate3(vec3 c, float s) {
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return mix(vec3(l), c, s);
}
`;

/** Direction <-> equirectangular UV (matching the sky LUT layout). */
export const GLSL_EQUIRECT = /* glsl */ `
vec2 sbDirToEquirect(vec3 d) {
  return vec2(atan(d.z, d.x) * 0.15915494 + 0.5, asin(clamp(d.y, -1.0, 1.0)) * 0.31830989 + 0.5);
}
vec3 sbEquirectToDir(vec2 uv) {
  float phi = (uv.x - 0.5) * 6.2831853;
  float theta = (uv.y - 0.5) * 3.14159265;
  return vec3(cos(theta) * cos(phi), sin(theta), cos(theta) * sin(phi));
}
`;
