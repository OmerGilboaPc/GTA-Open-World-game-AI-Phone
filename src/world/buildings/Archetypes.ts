import * as THREE from 'three';
import { RNG } from '../../core/math';
import { MeshBuilder } from '../MeshBuilder';
import {
  ACCENTS,
  NEONS,
  PASTELS,
  WHITES,
  col,
  ensureClockwise,
  facadeLoop,
  insetPoly,
  ledgeAlong,
  neonTube,
  plainLoop,
  rectPoly,
  signQuad,
  bladeQuad,
  slab,
  type Ctx,
  type Facade,
  Lot,
  type P2,
} from './Kit';
import { STYLE } from './FacadeMaterial';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

function baseFacade(ctx: Ctx, over: Partial<Facade> = {}): Facade {
  return {
    style: STYLE.PUNCHED,
    // quantised to cell centres so the shader can recover it exactly
    seed: (Math.floor(ctx.rng.next() * 4096) + 0.5) / 4096,
    floorH: 3.2,
    bayW: 3,
    winW: 1.4,
    winH: 1.6,
    groundH: 0,
    topH: 100,
    frame: 0,
    glass: 0,
    lit: 0.55,
    blinds: 0.5,
    ...over,
  };
}

/** Ring between an outline and its inset at height y (parapet tops). */
function ringCap(b: MeshBuilder, outer: P2[], inner: P2[], y: number) {
  const n = outer.length;
  const base = b.vertexCount;
  for (let i = 0; i < n; i++) {
    b.vertex(outer[i][0], y, outer[i][1], 0, 1, 0, outer[i][0], -outer[i][1]);
    b.vertex(inner[i][0], y, inner[i][1], 0, 1, 0, inner[i][0], -inner[i][1]);
  }
  for (let i = 0; i < n; i++) {
    const a = base + i * 2,
      c = base + ((i + 1) % n) * 2;
    b.idx.push(a, a + 1, c, a + 1, c + 1, c);
  }
}

/** Parapet + recessed roof for a footprint whose walls rise to `top`. */
function roofWithParapet(ctx: Ctx, lot: Lot, poly: P2[], roofY: number, top: number, trimCol: THREE.Color, inset = 0.3) {
  const inner = insetPoly(poly, inset);
  const t = lot.b(ctx, 'trim');
  t.setColor(trimCol);
  ringCap(t, poly, inner, top);
  // inner parapet faces (reverse winding faces inwards)
  plainLoop(t, [...inner].reverse(), roofY, top);
  const r = lot.b(ctx, 'roof');
  r.setColor(ROOF_TONES[Math.floor(lotRng(lot, Math.floor(roofY)).next() * ROOF_TONES.length)]);
  r.cap(inner, roofY, true);
  return inner;
}

/** Per-lot RNG so roof dressing does not shift the city layout's random stream. */
function lotRng(lot: Lot, salt: number) {
  return new RNG((Math.floor(lot.ox * 73.13) * 92821) ^ (Math.floor(lot.oz * 41.7) * 68917) ^ (salt * 1013904223));
}

const ROOF_TONES: [number, number, number][] = [
  [0.86, 0.86, 0.84], // white reflective coating
  [0.8, 0.79, 0.76],
  [0.66, 0.65, 0.63], // grey gravel
  [0.74, 0.7, 0.62], // tan membrane
  [0.55, 0.56, 0.58], // weathered dark
];

/**
 * Rooftop dressing: stair bulkhead, packaged HVAC units with ducts, small
 * condensers, skylights, solar arrays, dishes, drains and walkway pads.
 * Everything merges into the chunk batches (no extra draw calls).
 */
function roofClutter(ctx: Ctx, lot: Lot, x0: number, z0: number, x1: number, z1: number, y: number, n: number) {
  const r = lotRng(lot, Math.floor(y * 10) + 7);
  const W = x1 - x0,
    D = z1 - z0;
  if (W < 3 || D < 3) return;
  const used: [number, number, number, number][] = [];
  const place = (w: number, d: number, margin = 0.7): [number, number] | null => {
    if (w > W - 0.5 || d > D - 0.5) return null;
    for (let k = 0; k < 14; k++) {
      const x = r.range(x0 + w / 2 + 0.3, x1 - w / 2 - 0.3),
        z = r.range(z0 + d / 2 + 0.3, z1 - d / 2 - 0.3);
      if (used.some(([a, b, c, e]) => x + w / 2 + margin > a && x - w / 2 - margin < c && z + d / 2 + margin > b && z - d / 2 - margin < e)) continue;
      used.push([x - w / 2, z - d / 2, x + w / 2, z + d / 2]);
      return [x, z];
    }
    return null;
  };
  const t = lot.b(ctx, 'roofTrim');
  const m = lot.b(ctx, 'roofKit');
  const g = lot.b(ctx, 'darkGlass');
  const wy = lot.oy + y;
  let bulk: [number, number] | null = null;
  // stair / elevator bulkhead with a door and a drip slab
  if (W > 9 && D > 9 && r.chance(0.8)) {
    const bw = r.range(2.8, 3.6),
      bd = r.range(3.2, 4.4),
      bh = r.range(2.5, 3.1);
    bulk = place(bw + 0.4, bd + 1.4);
    if (bulk) {
      const [bx, bz] = bulk;
      const c = col(r.pick(WHITES));
      t.setColor(c);
      t.box(bx, y, bz, bw, bh, bd);
      t.setColor(c.clone().multiplyScalar(0.93));
      t.box(bx, y + bh, bz, bw + 0.3, 0.16, bd + 0.3);
      m.setColor([0.32, 0.34, 0.36]);
      m.box(bx, y + 0.02, bz - bd / 2 - 0.03, 0.95, 2.1, 0.06);
      m.setColor([0.75, 0.76, 0.77]);
      m.box(bx + 0.33, y + 1.0, bz - bd / 2 - 0.08, 0.12, 0.04, 0.06);
      lot.collide(ctx, bx - bw / 2, bz - bd / 2, bx + bw / 2, bz + bd / 2, y + bh + 0.2, 'roof');
    }
  }
  // packaged rooftop HVAC units (with fans, base rails and a duct)
  const nBig = Math.min(n, Math.floor((W * D) / 60) + 1);
  for (let i = 0; i < nBig; i++) {
    const rot = r.chance(0.5);
    const uw = r.range(2.0, 3.2),
      ud = r.range(1.3, 1.7),
      uh = r.range(1.0, 1.4);
    const sw = rot ? ud : uw,
      sd = rot ? uw : ud;
    const p = place(sw + 0.4, sd + 0.4);
    if (!p) continue;
    const [ux, uz] = p;
    m.setColor([0.42, 0.43, 0.44]);
    for (const o of [-0.35, 0.35]) m.box(ux + (rot ? o * sw : 0), y, uz + (rot ? 0 : o * sd), rot ? 0.12 : sw + 0.2, 0.14, rot ? sd + 0.2 : 0.12);
    const shade = r.range(0.62, 0.8);
    m.setColor([shade, shade * 1.01, shade * 1.02]);
    m.box(ux, y + 0.14, uz, sw, uh, sd);
    // louvred side panel
    m.setColor([shade * 0.7, shade * 0.71, shade * 0.72]);
    if (rot) m.box(ux + sw / 2 + 0.005, y + 0.3, uz, 0.02, uh * 0.6, sd * 0.7);
    else m.box(ux, y + 0.3, uz + sd / 2 + 0.005, sw * 0.7, uh * 0.6, 0.02);
    // fan shrouds on top
    const nf = uw > 2.6 ? 2 : 1;
    for (let f = 0; f < nf; f++) {
      const o = nf === 1 ? 0 : f === 0 ? -uw * 0.25 : uw * 0.25;
      const fx = ux + (rot ? 0 : o),
        fz = uz + (rot ? o : 0);
      m.setColor([0.2, 0.21, 0.22]);
      m.cylinder(fx, y + 0.14 + uh, fz, 0.48, 0.5, 0.12, 9, true);
      m.setColor([0.08, 0.08, 0.09]);
      m.cylinder(fx, y + 0.27 + uh, fz, 0.42, 0.42, 0.005, 9, true);
    }
    // supply duct running off one side and dropping into the roof
    if (r.chance(0.6)) {
      const len = r.range(2.0, 5.0);
      const dir = r.chance(0.5) ? 1 : -1;
      m.setColor([0.7, 0.71, 0.72]);
      if (rot) {
        const ex = ux + dir * (sw / 2 + len);
        if (ex > x0 + 0.5 && ex < x1 - 0.5) {
          m.box(ux + dir * (sw / 2 + len / 2), y + 0.55, uz, len, 0.5, 0.5);
          m.box(ex, y, uz, 0.6, 1.05, 0.6);
        }
      } else {
        const ez = uz + dir * (sd / 2 + len);
        if (ez > z0 + 0.5 && ez < z1 - 0.5) {
          m.box(ux, y + 0.55, uz + dir * (sd / 2 + len / 2), 0.5, 0.5, len);
          m.box(ux, y, ez, 0.6, 1.05, 0.6);
        }
      }
    }
  }
  // small split-system condensers (shared prop)
  for (let i = 0; i < n; i++) {
    const p = place(1.3, 1.1, 0.4);
    if (!p) continue;
    const [wx, wz] = lot.toWorld(p[0], p[1]);
    ctx.anchors.acUnits.push({ x: wx, y: wy, z: wz, rot: lot.theta + (r.chance(0.5) ? 0 : Math.PI / 2) });
  }
  // skylights
  if (r.chance(0.45)) {
    const k = r.int(1, 3);
    for (let i = 0; i < k; i++) {
      const p = place(1.6, 2.4, 0.5);
      if (!p) continue;
      t.setColor([0.85, 0.85, 0.83]);
      t.box(p[0], y, p[1], 1.4, 0.4, 2.2);
      g.setColor([1, 1, 1]);
      g.box(p[0], y + 0.4, p[1], 1.2, 0.1, 2.0, { sides: true, bottom: false });
    }
  }
  // solar array: tilted panels in rows
  if (W * D > 200 && r.chance(0.3)) {
    const rows = r.int(2, 4),
      len = Math.min(W * 0.5, r.range(5, 9));
    const p = place(len + 0.4, rows * 1.8 + 0.4);
    if (p) {
      const [sx, sz] = p;
      for (let k = 0; k < rows; k++) {
        const zc = sz - (rows * 1.8) / 2 + k * 1.8 + 0.9;
        const zA = zc - 0.55,
          zB = zc + 0.55;
        const yA = y + 0.35,
          yB = y + 0.85;
        m.setColor([0.55, 0.56, 0.58]);
        m.box(sx - len / 2 + 0.2, y, zB - 0.05, 0.06, 0.85, 0.06);
        m.box(sx + len / 2 - 0.2, y, zB - 0.05, 0.06, 0.85, 0.06);
        m.box(sx, y + 0.3, zA + 0.03, len + 0.04, 0.06, 0.06);
        g.setColor([0.55, 0.62, 0.8]);
        g.quad(
          [
            [sx - len / 2, yA, zA],
            [sx + len / 2, yA, zA],
            [sx + len / 2, yB, zB],
            [sx - len / 2, yB, zB],
          ],
          null,
          [
            [0, 0],
            [len, 0],
            [len, 1.2],
            [0, 1.2],
          ],
        );
        // panel frame lines
        m.setColor([0.75, 0.76, 0.78]);
        for (let q = 0; q <= Math.floor(len / 1.0); q++) {
          const qx = sx - len / 2 + Math.min(len, q * 1.0);
          m.quad(
            [
              [qx - 0.02, yA + 0.012, zA],
              [qx + 0.02, yA + 0.012, zA],
              [qx + 0.02, yB + 0.012, zB],
              [qx - 0.02, yB + 0.012, zB],
            ],
            null,
            [
              [0, 0],
              [0.04, 0],
              [0.04, 1],
              [0, 1],
            ],
          );
        }
      }
    }
  }
  // satellite dish / antenna mast
  if (r.chance(0.5)) {
    const p = place(1.1, 1.1, 0.3);
    if (p) {
      const [ax, az] = p;
      m.setColor([0.5, 0.5, 0.52]);
      m.box(ax, y, az, 0.7, 0.08, 0.7);
      m.cylinder(ax, y + 0.08, az, 0.04, 0.04, 1.1, 6, false);
      m.setColor([0.88, 0.88, 0.87]);
      m.sphere(ax, y + 1.25, az - 0.1, 0.42, 10, 6, 0.3);
    }
  }
  if (r.chance(0.25)) {
    const p = place(0.6, 0.6, 0.3);
    if (p) {
      m.setColor([0.3, 0.31, 0.32]);
      m.cylinder(p[0], y, p[1], 0.05, 0.03, r.range(3, 6), 5, true);
    }
  }
  // roof drains and a walkway of pads to the bulkhead
  t.setColor([0.12, 0.12, 0.13]);
  for (let i = 0; i < 2; i++) {
    const dx = r.range(x0 + 1, x1 - 1),
      dz = r.range(z0 + 1, z1 - 1);
    t.cylinder(dx, y + 0.005, dz, 0.2, 0.2, 0.02, 8, true);
  }
  if (bulk && used.length > 1) {
    const [tx, tz] = used[1];
    const [bx, bz] = bulk;
    const ex = (tx + used[1][2]) / 2,
      ez = (tz + used[1][3]) / 2;
    const L = Math.hypot(ex - bx, ez - bz);
    const steps = Math.floor(L / 1.1);
    t.setColor([0.6, 0.58, 0.55]);
    for (let k = 1; k < steps; k++) {
      const f = k / steps;
      t.box(bx + (ex - bx) * f, y, bz + (ez - bz) * f, 0.8, 0.03, 0.8);
    }
  }
}

// ---------------------------------------------------------------------------
// Ocean Drive Art Deco hotel
// ---------------------------------------------------------------------------
export function decoHotel(ctx: Ctx, lot: Lot, nameIdx: number) {
  const r = ctx.rng;
  const W = lot.W,
    D = lot.D;
  const floors = r.chance(0.15) ? 5 : r.int(3, 4);
  const gH = 4.3,
    fH = 3.25;
  const H = gH + (floors - 1) * fH;
  const par = 1.3;
  const wallC = col(r.pick(PASTELS));
  const accent = col(r.pick(ACCENTS));
  const neonC = col(r.pick(NEONS)).multiplyScalar(4);
  const trimC = r.chance(0.5) ? col(0xf7f5ef) : accent.clone().lerp(col(0xffffff), 0.35);
  const streamline = r.chance(0.42);
  const terrace = r.range(3.2, 4.8);
  const z0 = terrace;
  const rc = streamline ? Math.min(4, W * 0.15) : 0;
  const poly = rectPoly(-W / 2, z0, W / 2, D, [rc, rc, 0, 0], 8);

  const front = baseFacade(ctx, {
    style: streamline ? STYLE.RIBBON : STYLE.PUNCHED,
    floorH: fH,
    bayW: streamline ? 2.4 : 3.1,
    winW: 1.45,
    winH: streamline ? 1.45 : 1.65,
    groundH: gH,
    topH: H,
    frame: r.chance(0.7) ? 0 : 2,
    glass: 0,
    lit: 0.62,
    blinds: 0.55,
  });
  const side = baseFacade(ctx, { floorH: fH, bayW: 4.2, winW: 1.0, winH: 1.4, groundH: 0, topH: H, lit: 0.45, blinds: 0.7 });
  side.seed = front.seed;
  const fb = lot.b(ctx, 'facade');
  facadeLoop(fb, poly, 0, H + par, 0, (_s, _nx, nz) => {
    // in local space the front faces -Z; for rounded corners keep ribbon style
    if (nz < -0.3 || (streamline && nz < 0.3)) return { f: front, c: wallC };
    return { f: side, c: wallC };
  });
  fb.setMatrix(null);
  roofWithParapet(ctx, lot, poly, H + 0.05, H + par, trimC);
  roofClutter(ctx, lot, -W / 2 + 2, z0 + 2, W / 2 - 2, D - 2, H + 0.05, r.int(2, 4));
  lot.collide(ctx, -W / 2, z0, W / 2, D, H + par);

  const t = lot.b(ctx, 'trim');
  const n = lot.b(ctx, 'neon');
  const neonLines: [THREE.Vector3, THREE.Vector3][] = [];

  // ordering for the streamline outline: left arc -> right arc
  const ordered: P2[] = streamline ? poly.slice(0, 18) : [[-W / 2, z0], [W / 2, z0]];
  // Eyebrows above every upper window row
  t.setColor(trimC);
  for (let f = 1; f < floors; f++) {
    const y = gH + (f - 1) * fH + (streamline ? 2.5 : 2.62);
    if (streamline) ledgeAlong(t, ordered.map((p) => [p[0], p[1]] as P2), y, 0.65, 0.12);
    else {
      // per-window eyebrows
      const bays = Math.max(1, Math.round(W / front.bayW));
      const bw = W / bays;
      for (let k = 0; k < bays; k++) {
        const cx = -W / 2 + bw * (k + 0.5);
        if (Math.abs(cx) < 3.2 && !streamline) continue; // tower zone
        t.box(cx, y, z0 - 0.3, front.winW + 0.6, 0.12, 0.6);
      }
    }
  }
  // ground floor canopy band (eyebrow over storefront)
  t.setColor(trimC);
  if (streamline) ledgeAlong(t, ordered.map((p) => [p[0], p[1]] as P2), gH - 0.35, 1.2, 0.2);
  else t.box(0, gH - 0.35, z0 - 0.6, W, 0.22, 1.2);

  // cornice band + racing stripes
  t.setColor(accent);
  if (streamline) {
    for (let k = 0; k < 3; k++) ledgeAlong(t, ordered.map((p) => [p[0], p[1]] as P2), H + par - 0.45 - k * 0.32, 0.06, 0.14);
  } else {
    t.box(0, H + par - 0.5, z0 - 0.06, W + 0.1, 0.4, 0.14);
  }
  // neon along the parapet edge
  if (streamline) {
    for (let i = 0; i < ordered.length - 1; i++) {
      const a = ordered[i],
        b = ordered[i + 1];
      neonLines.push([V(a[0], H + par + 0.04, a[1] - 0.05), V(b[0], H + par + 0.04, b[1] - 0.05)]);
    }
  } else {
    neonLines.push([V(-W / 2, H + par + 0.04, z0 - 0.08), V(W / 2, H + par + 0.04, z0 - 0.08)]);
  }

  const name = ctx.signs.hotels[nameIdx % ctx.signs.hotels.length];
  const blade = ctx.signs.blades[nameIdx % ctx.signs.blades.length];
  const sg = lot.b(ctx, 'signs');

  if (!streamline) {
    // central stepped tower with fins
    const tw = Math.min(7.5, W * 0.3);
    const extra = r.range(3, 6.5);
    const tz0 = z0 - 0.5;
    const tc = accent.clone().lerp(wallC, 0.55);
    const tf = lot.b(ctx, 'facade');
    const towerF = baseFacade(ctx, { floorH: fH, bayW: tw, winW: 1.1, winH: 2.3, groundH: gH, topH: H, lit: 0.7 });
    towerF.seed = front.seed;
    const tpoly = rectPoly(-tw / 2, tz0, tw / 2, z0 + 0.4);
    facadeLoop(tf, tpoly, 0, H + par + extra, 0, () => ({ f: towerF, c: tc }));
    tf.setMatrix(null);
    // ziggurat steps
    let w = tw,
      y = H + par + extra;
    t.setColor(tc);
    for (let k = 0; k < 3; k++) {
      t.box(0, y, (tz0 + z0 + 0.4) / 2, w, 0.12, z0 + 0.4 - tz0 + 0.3);
      w *= 0.72;
      const sh = 1.3 - k * 0.25;
      t.box(0, y, (tz0 + z0 + 0.4) / 2, w, sh, z0 + 0.4 - tz0);
      neonLines.push([V(-w / 2, y + sh + 0.05, tz0 - 0.05), V(w / 2, y + sh + 0.05, tz0 - 0.05)]);
      y += sh;
    }
    // fins
    t.setColor(trimC);
    for (const fx of [-tw / 2 + 0.6, 0, tw / 2 - 0.6]) {
      if (fx === 0 && tw < 6) continue;
      t.box(fx, gH, tz0 - 0.25, 0.22, H + par + extra - gH - 0.2, 0.5);
    }
    neonLines.push([V(-tw / 2 - 0.02, gH, tz0 - 0.05), V(-tw / 2 - 0.02, H + par + extra, tz0 - 0.05)]);
    neonLines.push([V(tw / 2 + 0.02, gH, tz0 - 0.05), V(tw / 2 + 0.02, H + par + extra, tz0 - 0.05)]);
    // name on parapet wings, blade on tower front
    const wingW = (W - tw) / 2 - 1.2;
    if (wingW > 4) {
      signQuad(sg, name, -tw / 2 - wingW / 2 - 0.4, H + par * 0.55, z0 - 0.12, 0.85, wingW);
    }
    // blade sign: panel + letters on both sides
    const bh = Math.min((floors - 1) * fH + 1.5, blade.aspect < 0.25 ? 10 : 8);
    const bw = bh * blade.aspect;
    t.setColor(accent);
    t.box(0, gH + 0.6, tz0 - 0.35 - bw / 2, 0.18, bh + 0.4, bw + 0.5);
    bladeQuad(sg, blade, -0.1, gH + 0.8, tz0 - 0.35 - bw / 2, bh);
    bladeQuad(sg, blade, 0.1, gH + 0.8, tz0 - 0.35 - bw / 2, bh, true);
    neonLines.push([V(0, gH + 0.4, tz0 - 0.6 - bw), V(0, gH + bh + 1.2, tz0 - 0.6 - bw)]);
  } else {
    // streamline: central pylon/fin with blade sign
    const ph = H + par + r.range(3.5, 6);
    t.setColor(accent);
    t.box(0, 0, z0 - 0.6, 0.6, ph, 1.4);
    t.setColor(trimC);
    t.box(0, ph, z0 - 0.6, 1.1, 0.25, 1.9);
    neonLines.push([V(0, gH, z0 - 1.33), V(0, ph, z0 - 1.33)]);
    const bh = Math.min((floors - 1) * fH, 9);
    const bw = bh * blade.aspect;
    bladeQuad(sg, blade, -0.32, gH + 0.4, z0 - 1.4 - bw / 2 + 0.3, bh);
    bladeQuad(sg, blade, 0.32, gH + 0.4, z0 - 1.4 - bw / 2 + 0.3, bh, true);
    t.setColor(accent);
    t.box(0, gH + 0.2, z0 - 1.4 - bw / 2 + 0.3, 0.5, bh + 0.4, bw + 0.3);
    // name above the storefront canopy
    signQuad(sg, name, 0, gH + 0.45, z0 - 1.3, 0.8, W * 0.5);
    // racing stripes neon on the corners
    for (let i = 0; i < ordered.length - 1; i++) {
      const a = ordered[i],
        b = ordered[i + 1];
      neonLines.push([V(a[0], gH - 0.12, a[1] - 1.25), V(b[0], gH - 0.12, b[1] - 1.25)]);
    }
  }

  // neon tubes
  n.setColor(neonC);
  for (const [a, b] of neonLines) neonTube(n, a, b, 0.05);

  // terrace: raised porch, planters, awning, café sets
  const pv = lot.b(ctx, 'pavers');
  const tY = 0.18;
  pv.box(0, 0, z0 / 2, W - 0.6, tY, z0);
  const fab = lot.b(ctx, 'fabric');
  const awnC = r.chance(0.5) ? accent : col(r.pick([0xffffff, 0x3d566e, 0x8a1c2b, 0x1b4965, 0x2b9348]));
  fab.setColor(awnC);
  const aw0 = gH - 0.75,
    aw1 = gH - 1.25;
  const ax = W / 2 - 0.6;
  fab.quad(
    [
      [-ax, aw0, z0 - 0.05],
      [ax, aw0, z0 - 0.05],
      [ax, aw1, 0.5],
      [-ax, aw1, 0.5],
    ],
    null,
    [
      [0, 0],
      [W, 0],
      [W, z0],
      [0, z0],
    ],
  );
  // awning valance
  fab.quad(
    [
      [-ax, aw1, 0.5],
      [ax, aw1, 0.5],
      [ax, aw1 - 0.35, 0.5],
      [-ax, aw1 - 0.35, 0.5],
    ],
    null,
    [
      [0, 0],
      [W, 0],
      [W, 0.35],
      [0, 0.35],
    ],
  );
  const m = lot.b(ctx, 'metal');
  m.setColor([0.15, 0.15, 0.16]);
  for (const px of [-ax + 0.1, ax - 0.1]) m.cylinder(px, 0, 0.55, 0.04, 0.04, aw1, 6, false);
  // lights under the awning for night ambience
  for (let x = -ax + 2; x < ax - 1; x += 4) {
    const [wx, wz] = lot.toWorld(x, z0 * 0.5);
    ctx.anchors.lights.push({ x: wx, y: lot.oy + aw1 - 0.3, z: wz, color: col(0xffb26b), r: 6 });
  }
  const nCafe = Math.floor((W - 4) / 3.2);
  for (let i = 0; i < nCafe; i++) {
    const x = -W / 2 + 2.2 + i * 3.2 + r.range(-0.2, 0.2);
    if (Math.abs(x) < 1.6) continue; // entrance path
    const [wx, wz] = lot.toWorld(x, z0 * 0.5);
    ctx.anchors.cafes.push({ x: wx, z: wz, rot: lot.theta + r.range(-0.3, 0.3) });
  }
  const [ex, ez] = lot.toWorld(0, 0);
  ctx.anchors.entrances.push({ x: ex, z: ez });
}

// ---------------------------------------------------------------------------
// Collins Avenue MiMo resort hotel with balconies and rooftop sign
// ---------------------------------------------------------------------------
export function mimoHotel(ctx: Ctx, lot: Lot, nameIdx: number) {
  const r = ctx.rng;
  const W = lot.W,
    D = lot.D;
  const floors = r.int(7, 13);
  const gH = 5.2,
    fH = 3.05;
  const H = gH + (floors - 1) * fH;
  const z0 = r.range(6, 9);
  const wallC = col(r.chance(0.55) ? r.pick(WHITES) : r.pick(PASTELS));
  const accent = col(r.pick(ACCENTS));
  const rc = r.chance(0.35) ? 6 : 0;
  // slab block (MiMo resorts are thin slabs with a pool deck behind)
  const z1 = Math.min(D - 6, z0 + r.range(15, 20));
  const poly = rectPoly(-W / 2, z0, W / 2, z1, [rc, rc, 0, 0], 8);
  const front = baseFacade(ctx, { style: STYLE.RIBBON, floorH: fH, bayW: 3.4, winW: 2.6, winH: 2.25, groundH: gH, topH: H, frame: 2, glass: r.pick([0, 1, 2]), lit: 0.58, blinds: 0.6 });
  const back = { ...front, style: STYLE.PUNCHED, bayW: 3.4, winW: 2.2, winH: 2.0, groundH: 4.2 };
  const side = baseFacade(ctx, { floorH: fH, bayW: 2.3, winW: 0.9, winH: 0.95, groundH: 0, topH: H, frame: 0, lit: 0.4 });
  side.seed = front.seed;
  back.seed = front.seed;
  const fb = lot.b(ctx, 'facade');
  facadeLoop(fb, poly, 0, H + 1, 0, (_s, _nx, nz) => (nz < -0.3 ? { f: front, c: wallC } : nz > 0.5 ? { f: back, c: wallC } : { f: side, c: wallC }));
  fb.setMatrix(null);
  roofWithParapet(ctx, lot, poly, H + 0.05, H + 1, wallC);
  lot.collide(ctx, -W / 2, z0, W / 2, z1, H + 1);
  roofClutter(ctx, lot, -W / 2 + 3, z0 + 3, W / 2 - 3, z1 - 3, H + 0.05, r.int(3, 6));
  // side walls get a tall accent panel (MiMo "cheese-grater" screen / colour band)
  {
    const tt = lot.b(ctx, 'trim');
    tt.setColor(accent.clone().lerp(wallC, 0.25));
    const sw = Math.min(6, (z1 - z0) * 0.4);
    const sz = (z0 + z1) / 2;
    tt.box(-W / 2 - 0.25, gH, sz, 0.5, H - gH + 0.6, sw);
    tt.box(W / 2 + 0.25, gH, sz, 0.5, H - gH + 0.6, sw);
  }
  // pool deck behind the slab
  {
    const deckD = D - z1;
    const pv = lot.b(ctx, 'pavers');
    pv.box(0, 0, z1 + deckD / 2, W - 1, 0.35, deckD - 0.6);
    const [px, pz] = lot.toWorld(r.range(-W / 6, W / 6), z1 + deckD * 0.55);
    ctx.anchors.pools.push({ x: px, z: pz, w: Math.min(W * 0.45, 22), d: Math.min(deckD * 0.45, 9), rot: lot.theta, y: lot.oy + 0.35 });
    for (let k = 0; k < 5; k++) {
      const [qx, qz] = lot.toWorld(r.range(-W / 2 + 2, W / 2 - 2), r.range(z1 + 2, D - 1.5));
      ctx.anchors.palms.push({ x: qx, z: qz, kind: r.int(0, 2), h: r.range(8, 13) });
    }
    for (let x = -W / 2 + 3; x < W / 2 - 2; x += 2.2) {
      if (!r.chance(0.6)) continue;
      const [lx, lz] = lot.toWorld(x, z1 + deckD * 0.2);
      ctx.anchors.loungers.push({ x: lx, z: lz, rot: lot.theta + Math.PI, y: lot.oy + 0.35 });
    }
  }

  // balconies on the front
  const t = lot.b(ctx, 'trim');
  const m = lot.b(ctx, 'metal');
  const gr = lot.b(ctx, 'glassRail');
  const railType = r.int(0, 2);
  const bd = 1.7;
  const bx = W / 2 - rc - 0.3;
  for (let f = 1; f < floors; f++) {
    const y = gH + (f - 1) * fH - 0.05;
    t.setColor(f % 2 === 0 && r.chance(0.3) ? accent : col(0xf5f3ee));
    t.box(0, y, z0 - bd / 2, bx * 2, 0.2, bd);
    if (railType === 0) {
      // solid stucco parapet
      t.box(0, y + 0.2, z0 - bd + 0.06, bx * 2, 0.95, 0.12);
    } else if (railType === 1) {
      gr.setColor([0.55, 0.7, 0.68]);
      gr.quad(
        [
          [-bx, y + 0.2, z0 - bd + 0.05],
          [-bx, y + 1.25, z0 - bd + 0.05],
          [bx, y + 1.25, z0 - bd + 0.05],
          [bx, y + 0.2, z0 - bd + 0.05],
        ],
        [0, 0, -1],
        [
          [0, 0],
          [0, 1],
          [1, 1],
          [1, 0],
        ],
      );
      m.setColor([0.75, 0.76, 0.78]);
      m.box(0, y + 1.22, z0 - bd + 0.05, bx * 2, 0.05, 0.07);
    } else {
      m.setColor([0.2, 0.2, 0.22]);
      m.box(0, y + 1.0, z0 - bd + 0.05, bx * 2, 0.06, 0.06);
      const rl = lot.b(ctx, 'rail');
      rl.setColor([0.2, 0.2, 0.22]);
      rl.wall(bx, z0 - bd + 0.05, -bx, z0 - bd + 0.05, y + 0.2, y + 1.0, 0, 0);
    }
    // dividers
    t.setColor(col(0xf5f3ee));
    for (let x = -bx; x <= bx + 0.01; x += front.bayW * 2) t.box(x, y + 0.2, z0 - bd / 2, 0.12, fH - 0.25, bd);
  }

  // MiMo floating roof slab
  t.setColor(col(0xfbfaf6));
  slab(t, rectPoly(-W / 2 - 1.2, z0 - 2.2, W / 2 + 1.2, z1 + 1.2, [rc + 1, rc + 1, 0.5, 0.5], 8), H + 1, 0.35);

  // porte-cochère canopy over the drop-off
  const cw = Math.min(16, W * 0.5);
  t.setColor(col(0xfbfaf6));
  slab(t, rectPoly(-cw / 2, 0.8, cw / 2, z0, [3, 3, 0, 0], 8), 4.1, 0.32);
  m.setColor([0.85, 0.86, 0.88]);
  for (const px of [-cw / 2 + 1.5, cw / 2 - 1.5]) m.cylinder(px, 0, 2.5, 0.12, 0.12, 4.1, 10, false);
  const nc = lot.b(ctx, 'neon');
  nc.setColor(col(0xfff1d6).multiplyScalar(3));
  neonTube(nc, V(-cw / 2 + 2, 4.08, 0.7), V(cw / 2 - 2, 4.08, 0.7), 0.04);
  for (let x = -cw / 2 + 2; x < cw / 2 - 1; x += 3.5) {
    const [wx, wz] = lot.toWorld(x, z0 * 0.55);
    ctx.anchors.lights.push({ x: wx, y: lot.oy + 3.9, z: wz, color: col(0xffd7a0), r: 8 });
  }
  // rooftop sign letters on a steel frame
  const name = ctx.signs.hotels[(nameIdx + 7) % ctx.signs.hotels.length];
  const sh = Math.min(4.2, W * 0.12);
  const sg = lot.b(ctx, 'signs');
  const sw = signQuad(sg, name, 0, H + 1.35 + 0.6 + sh / 2, z0 + 1.2, sh, W * 0.85);
  m.setColor([0.25, 0.25, 0.27]);
  for (let x = -sw / 2; x <= sw / 2 + 0.01; x += sw / 4) m.box(x, H + 1.35, z0 + 1.4, 0.12, 0.6 + sh, 0.12);
  m.box(0, H + 1.35 + 0.5, z0 + 1.4, sw, 0.12, 0.12);
  // pool deck palms near the entrance
  for (const sx of [-1, 1]) {
    const [px, pz] = lot.toWorld(sx * (cw / 2 + 2.5), 2.5);
    ctx.anchors.palms.push({ x: px, z: pz, kind: 1, h: r.range(9, 13) });
  }
  const [ex, ez] = lot.toWorld(0, 0);
  ctx.anchors.entrances.push({ x: ex, z: ez });
}

// ---------------------------------------------------------------------------
// Modern glass / balcony tower on a podium
// ---------------------------------------------------------------------------
export function glassTower(ctx: Ctx, lot: Lot, opts: { minFloors?: number; maxFloors?: number } = {}) {
  const r = ctx.rng;
  const W = lot.W,
    D = lot.D;
  const podF = r.int(3, 4);
  const pFH = 4.2;
  const pH = podF * pFH;
  const podC = col(r.pick([0xe8e6e1, 0xd9d6d0, 0xf2f0eb, 0xc9cdd2]));
  const ppoly = rectPoly(-W / 2, 0, W / 2, D, [2, 2, 2, 2], 4);
  const pf = baseFacade(ctx, { style: STYLE.PUNCHED, floorH: pFH, bayW: 4.0, winW: 3.0, winH: 2.4, groundH: 5.0, topH: pH, frame: 3, glass: 1, lit: 0.5, blinds: 0.2 });
  const fb = lot.b(ctx, 'facade');
  facadeLoop(fb, ppoly, 0, pH + 1, 0, () => ({ f: pf, c: podC }));
  fb.setMatrix(null);
  roofWithParapet(ctx, lot, ppoly, pH + 0.05, pH + 1, podC);
  lot.collide(ctx, -W / 2, 0, W / 2, D, pH + 1);

  // tower
  const floors = r.int(opts.minFloors ?? 20, opts.maxFloors ?? 44);
  const fH = 3.3;
  const tw = Math.min(W - 8, r.range(24, 34));
  const td = Math.min(D - 8, r.range(20, 30));
  const tcz = D / 2 + r.range(-2, 2);
  const radius = r.pick([0, 0, 5, 9, td / 2 - 0.5]);
  const tpoly = rectPoly(-tw / 2, tcz - td / 2, tw / 2, tcz + td / 2, [radius, radius, radius, radius], 10);
  const H = floors * fH;
  const balconies = r.chance(0.5);
  const glassType = balconies ? r.pick([0, 1]) : r.pick([1, 2, 3, 4]);
  const tf = baseFacade(ctx, { style: STYLE.CURTAIN, floorH: fH, bayW: 1.55, winW: 1.5, winH: fH, groundH: 0, topH: H - 0.2, frame: r.pick([1, 2, 3]), glass: glassType, lit: 0.5, blinds: 0.5 });
  const tColor = col(0xffffff);
  const tb = lot.b(ctx, 'facade');
  tb.setMatrix(lot.m.clone().multiply(new THREE.Matrix4().makeTranslation(0, pH, 0)));
  facadeLoop(tb, tpoly, 0, H, 0, () => ({ f: tf, c: tColor }));
  tb.setMatrix(null);
  lot.collide(ctx, -tw / 2, tcz - td / 2, tw / 2, tcz + td / 2, pH + H);

  const t = lot.b(ctx, 'trim');
  t.setMatrix(lot.m.clone().multiply(new THREE.Matrix4().makeTranslation(0, pH, 0)));
  const gr = lot.b(ctx, 'glassRail');
  gr.setMatrix(t.matrix);
  if (balconies) {
    const out = insetPoly(tpoly, -2.1);
    for (let f = 1; f < floors; f++) {
      const y = f * fH - 0.12;
      t.setColor(col(0xf7f7f4));
      slab(t, out, y, 0.24);
      gr.setColor([0.5, 0.66, 0.66]);
      const rail = insetPoly(out, 0.05);
      for (let i = 0; i < rail.length; i++) {
        const a = rail[i],
          b = rail[(i + 1) % rail.length];
        gr.wall(a[0], a[1], b[0], b[1], y + 0.24, y + 1.3);
      }
    }
  } else {
    // slab edge fins every few floors for scale
    for (let f = 4; f < floors; f += 4) {
      t.setColor(col(0xd8dadd));
      slab(t, insetPoly(tpoly, -0.25), f * fH - 0.1, 0.2);
    }
  }
  // crown: setback floors + LED bands + mechanical screen
  const crownC = col(r.pick(NEONS)).multiplyScalar(3.5);
  const crown = insetPoly(tpoly, 2.2);
  const cb = lot.b(ctx, 'facade');
  cb.setMatrix(lot.m.clone().multiply(new THREE.Matrix4().makeTranslation(0, pH + H, 0)));
  const cf = { ...tf, topH: fH * 2 - 0.2, lit: 0.3 };
  facadeLoop(cb, crown, 0, fH * 2 + 2.5, 0, () => ({ f: cf, c: tColor }));
  cb.setMatrix(null);
  t.setMatrix(lot.m.clone().multiply(new THREE.Matrix4().makeTranslation(0, pH + H, 0)));
  t.setColor(col(0xe9ebee));
  slab(t, tpoly, 0, 0.35);
  slab(t, insetPoly(crown, -0.6), fH * 2 + 2.5, 0.4);
  const rf = lot.b(ctx, 'roof');
  rf.setMatrix(t.matrix);
  rf.setColor([0.6, 0.6, 0.6]);
  rf.cap(crown, fH * 2 + 2.45, true);
  const n = lot.b(ctx, 'neon');
  n.setMatrix(t.matrix);
  n.setColor(crownC);
  const ringPts = (p: P2[], y: number) => {
    for (let i = 0; i < p.length; i++) {
      const a = p[i],
        b = p[(i + 1) % p.length];
      neonTube(n, V(a[0], y, a[1]), V(b[0], y, b[1]), 0.12);
    }
  };
  ringPts(insetPoly(tpoly, -0.05), 0.4);
  ringPts(insetPoly(crown, -0.65), fH * 2 + 2.95);
  if (r.chance(0.35)) {
    const m = lot.b(ctx, 'metal');
    m.setMatrix(t.matrix);
    m.setColor([0.7, 0.72, 0.75]);
    m.cylinder(0, fH * 2 + 2.9, tcz, 0.35, 0.08, r.range(12, 24), 8, true);
    // aircraft warning light
    const [ax, az] = lot.toWorld(0, tcz);
    ctx.anchors.lights.push({ x: ax, z: az, y: lot.oy + pH + H + fH * 2 + 20, color: col(0xff2020), r: 0 });
  }
  t.setMatrix(lot.m);
  n.setMatrix(lot.m);
  // podium rooftop amenity: pool + palms
  const poolW = Math.min(14, W - tw - 6);
  if (poolW > 5) {
    const px = tw / 2 + 1 + poolW / 2 > W / 2 - 2 ? -(tw / 2 + 1 + poolW / 2) : tw / 2 + 1 + poolW / 2;
    const [wx, wz] = lot.toWorld(px, D * 0.5);
    ctx.anchors.pools.push({ x: wx, z: wz, w: poolW * 0.6, d: 8, rot: lot.theta, y: lot.oy + pH + 0.1 });
  }
  const [ex, ez] = lot.toWorld(0, 0);
  ctx.anchors.entrances.push({ x: ex, z: ez });
  // street palms in front
  for (let x = -W / 2 + 4; x < W / 2 - 2; x += 9) {
    const [px, pz] = lot.toWorld(x, -1.2);
    ctx.anchors.palms.push({ x: px, z: pz, kind: 0, h: r.range(10, 14) });
  }
}

// ---------------------------------------------------------------------------
// Low-rise commercial: shops with storefronts, signage and awnings
// ---------------------------------------------------------------------------
/** `dual`: storefronts, sign and awning on the back too (shops facing a plaza). */
export function shopBuilding(ctx: Ctx, lot: Lot, dual = false) {
  const r = ctx.rng;
  const W = lot.W,
    D = lot.D;
  const floors = r.int(1, 3);
  const gH = 4.6,
    fH = 3.2;
  const H = gH + (floors - 1) * fH;
  const par = r.range(1.0, 2.2);
  const wallC = col(r.pick([...PASTELS, ...WHITES, 0xd9a47a, 0xc9b79c]));
  const poly = rectPoly(-W / 2, 0, W / 2, D);
  const f = baseFacade(ctx, { floorH: fH, bayW: 3, winW: 1.5, winH: 1.7, groundH: gH, topH: H, frame: r.int(0, 3), lit: 0.5 });
  const side = { ...f, groundH: 0, bayW: 6, winW: 1.0 };
  const fb = lot.b(ctx, 'facade');
  facadeLoop(fb, poly, 0, H + par, 0, (_s, _x, nz) => (nz < -0.5 || (dual && nz > 0.5) ? { f, c: wallC } : { f: side, c: wallC }));
  fb.setMatrix(null);
  roofWithParapet(ctx, lot, poly, H + 0.05, H + par, wallC);
  roofClutter(ctx, lot, -W / 2 + 1, 1, W / 2 - 1, D - 1, H + 0.05, r.int(1, 3));
  lot.collide(ctx, -W / 2, 0, W / 2, D, H + par);
  const t = lot.b(ctx, 'trim');
  // stepped deco parapet crown
  if (r.chance(0.5)) {
    t.setColor(wallC.clone().multiplyScalar(0.92));
    t.box(0, H + par, 0.4, W * 0.4, 0.9, 0.8);
    t.box(0, H + par + 0.9, 0.4, W * 0.2, 0.6, 0.8);
  }
  // sign + awning (+ the same on the back for plaza-facing shops)
  const shop = ctx.signs.shops[r.int(0, ctx.signs.shops.length - 1)];
  const awnC = col(r.pick([0x1b4965, 0x8a1c2b, 0x2b9348, 0x3d566e, 0xe76f51, 0xf4a261, 0x264653]));
  const hasAwn = r.chance(0.7);
  const frontage = (L: Lot) => {
    const sg = L.b(ctx, 'signs');
    signQuad(sg, shop, 0, gH - 0.42, -0.08, 0.62, W * 0.75);
    sg.setMatrix(null);
    if (hasAwn) {
      const fab = L.b(ctx, 'fabric');
      fab.setColor(awnC);
      const a0 = gH - 0.95,
        a1 = gH - 1.6;
      const ax = W / 2 - 0.3;
      fab.quad(
        [
          [-ax, a0, -0.05],
          [ax, a0, -0.05],
          [ax, a1, -1.8],
          [-ax, a1, -1.8],
        ],
        null,
        [
          [0, 0],
          [W, 0],
          [W, 2],
          [0, 2],
        ],
      );
      fab.quad(
        [
          [-ax, a1, -1.8],
          [ax, a1, -1.8],
          [ax, a1 - 0.3, -1.8],
          [-ax, a1 - 0.3, -1.8],
        ],
        null,
        [
          [0, 0],
          [W, 0],
          [W, 0.3],
          [0, 0.3],
        ],
      );
      fab.setMatrix(null);
    }
    const [lx, lz] = L.toWorld(0, -1);
    ctx.anchors.lights.push({ x: lx, y: L.oy + gH - 0.8, z: lz, color: col(0xffe2b8), r: 6 });
    const [ex, ez] = L.toWorld(0, 0);
    ctx.anchors.entrances.push({ x: ex, z: ez });
  };
  frontage(lot);
  if (dual) {
    const [bx, bz] = lot.toWorld(0, D);
    frontage(new Lot(bx, lot.oy, bz, -lot.fx, -lot.fz, W, D));
  }
}

// ---------------------------------------------------------------------------
// Residential apartment block (garden apartments / walk-ups)
// ---------------------------------------------------------------------------
export function apartment(ctx: Ctx, lot: Lot) {
  const r = ctx.rng;
  const W = lot.W,
    D = lot.D;
  const floors = r.int(3, 6);
  const gH = r.chance(0.3) ? 4.2 : 0;
  const fH = 3.0;
  const H = (gH > 0 ? gH : fH) + (floors - 1) * fH;
  const z0 = r.range(2, 5);
  const wallC = col(r.pick([...PASTELS, ...WHITES]));
  const poly = rectPoly(-W / 2, z0, W / 2, D);
  const f = baseFacade(ctx, { floorH: fH, bayW: r.range(2.8, 3.6), winW: 1.3, winH: 1.5, groundH: gH, topH: H, frame: r.pick([0, 0, 2]), lit: 0.6, blinds: 0.7 });
  const side = { ...f, groundH: 0, bayW: 4.0, winW: 1.0 };
  const fb = lot.b(ctx, 'facade');
  facadeLoop(fb, poly, 0, H + 0.9, 0, (_s, _x, nz) => (nz < -0.5 ? { f, c: wallC } : { f: side, c: wallC }));
  fb.setMatrix(null);
  roofWithParapet(ctx, lot, poly, H + 0.05, H + 0.9, wallC);
  roofClutter(ctx, lot, -W / 2 + 1, z0 + 1, W / 2 - 1, D - 1, H + 0.05, r.int(2, 5));
  lot.collide(ctx, -W / 2, z0, W / 2, D, H + 1);
  const t = lot.b(ctx, 'trim');
  const m = lot.b(ctx, 'metal');
  // small balconies
  if (r.chance(0.6)) {
    const bays = Math.max(1, Math.round(W / f.bayW));
    const bw = W / bays;
    for (let fl = 1; fl < floors; fl++) {
      const y = (gH > 0 ? gH : fH) + (fl - 1) * fH - 0.05;
      for (let k = 0; k < bays; k++) {
        if ((k + fl) % 2 === 1) continue;
        const cx = -W / 2 + bw * (k + 0.5);
        t.setColor(col(0xf1efe9));
        t.box(cx, y, z0 - 0.55, f.winW + 0.9, 0.14, 1.1);
        m.setColor([0.12, 0.12, 0.13]);
        m.box(cx, y + 0.95, z0 - 1.07, f.winW + 0.9, 0.05, 0.05);
        const rl = lot.b(ctx, 'rail');
        rl.setColor([0.12, 0.12, 0.13]);
        const hw2 = f.winW / 2 + 0.45;
        rl.wall(cx + hw2, z0 - 1.07, cx - hw2, z0 - 1.07, y + 0.14, y + 0.96, 0, 0);
        rl.wall(cx - hw2, z0 - 1.07, cx - hw2, z0, y + 0.14, y + 0.96, 0, 0);
        rl.wall(cx + hw2, z0, cx + hw2, z0 - 1.07, y + 0.14, y + 0.96, 0, 0);
      }
    }
  }
  // entrance canopy + wall AC units
  t.setColor(col(0xf5f3ee));
  t.box(0, 2.6, z0 - 0.8, 3.2, 0.15, 1.6);
  for (let i = 0; i < floors; i++) {
    if (!r.chance(0.5)) continue;
    const x = r.range(-W / 2 + 1, W / 2 - 1);
    const y = (gH > 0 ? gH : 0) + i * fH + 0.6;
    const [wx, wz] = lot.toWorld(x, z0 - 0.3);
    ctx.anchors.acUnits.push({ x: wx, y: lot.oy + y, z: wz, rot: lot.theta });
  }
  // front garden palms
  if (z0 > 3) {
    const [px, pz] = lot.toWorld(r.range(-W / 2 + 2, W / 2 - 2), z0 * 0.45);
    ctx.anchors.palms.push({ x: px, z: pz, kind: r.int(0, 2), h: r.range(6, 11) });
    const [hx, hz] = lot.toWorld(0, 0.7);
    ctx.anchors.hedges.push({ x: hx, z: hz, w: W - 4, d: 0.8, h: 0.9, rot: lot.theta });
  }
  const [ex, ez] = lot.toWorld(0, 0);
  ctx.anchors.entrances.push({ x: ex, z: ez });
}

// ---------------------------------------------------------------------------
// Mediterranean-revival house with barrel-tile hip roof, garden and pool
// ---------------------------------------------------------------------------
function hipRoof(b: MeshBuilder, x0: number, z0: number, x1: number, z1: number, y: number, pitch: number) {
  const w = x1 - x0,
    d = z1 - z0;
  const alongX = w >= d;
  const half = (alongX ? d : w) / 2;
  const rh = half * Math.tan(pitch);
  const slopeLen = Math.hypot(half, rh);
  if (alongX) {
    const rx0 = x0 + half,
      rx1 = x1 - half,
      zc = (z0 + z1) / 2;
    // north slope (faces -z)
    b.quad(
      [
        [x0, y, z0],
        [rx0, y + rh, zc],
        [rx1, y + rh, zc],
        [x1, y, z0],
      ],
      null,
      [
        [0, 0],
        [half, slopeLen],
        [w - half, slopeLen],
        [w, 0],
      ],
    );
    b.quad(
      [
        [x1, y, z1],
        [rx1, y + rh, zc],
        [rx0, y + rh, zc],
        [x0, y, z1],
      ],
      null,
      [
        [0, 0],
        [half, slopeLen],
        [w - half, slopeLen],
        [w, 0],
      ],
    );
    // hip ends
    const ia = b.vertexCount;
    const nW = new THREE.Vector3(-rh, half, 0).normalize();
    b.vertex(x0, y, z1, nW.x, nW.y, nW.z, 0, 0);
    b.vertex(rx0, y + rh, zc, nW.x, nW.y, nW.z, half, slopeLen);
    b.vertex(x0, y, z0, nW.x, nW.y, nW.z, d, 0);
    b.idx.push(ia, ia + 1, ia + 2);
    const ib = b.vertexCount;
    const nE = new THREE.Vector3(rh, half, 0).normalize();
    b.vertex(x1, y, z0, nE.x, nE.y, nE.z, 0, 0);
    b.vertex(rx1, y + rh, zc, nE.x, nE.y, nE.z, half, slopeLen);
    b.vertex(x1, y, z1, nE.x, nE.y, nE.z, d, 0);
    b.idx.push(ib, ib + 1, ib + 2);
  } else {
    const rz0 = z0 + half,
      rz1 = z1 - half,
      xc = (x0 + x1) / 2;
    b.quad(
      [
        [x1, y, z0],
        [xc, y + rh, rz0],
        [xc, y + rh, rz1],
        [x1, y, z1],
      ],
      null,
      [
        [0, 0],
        [half, slopeLen],
        [d - half, slopeLen],
        [d, 0],
      ],
    );
    b.quad(
      [
        [x0, y, z1],
        [xc, y + rh, rz1],
        [xc, y + rh, rz0],
        [x0, y, z0],
      ],
      null,
      [
        [0, 0],
        [half, slopeLen],
        [d - half, slopeLen],
        [d, 0],
      ],
    );
    const ia = b.vertexCount;
    const nN = new THREE.Vector3(0, half, -rh).normalize();
    b.vertex(x0, y, z0, nN.x, nN.y, nN.z, 0, 0);
    b.vertex(xc, y + rh, rz0, nN.x, nN.y, nN.z, half, slopeLen);
    b.vertex(x1, y, z0, nN.x, nN.y, nN.z, w, 0);
    b.idx.push(ia, ia + 1, ia + 2);
    const ib = b.vertexCount;
    const nS = new THREE.Vector3(0, half, rh).normalize();
    b.vertex(x1, y, z1, nS.x, nS.y, nS.z, 0, 0);
    b.vertex(xc, y + rh, rz1, nS.x, nS.y, nS.z, half, slopeLen);
    b.vertex(x0, y, z1, nS.x, nS.y, nS.z, w, 0);
    b.idx.push(ib, ib + 1, ib + 2);
  }
  return rh;
}

export function house(ctx: Ctx, lot: Lot) {
  const r = ctx.rng;
  const W = lot.W,
    D = lot.D;
  const hw = Math.min(W - 5, r.range(12, 18));
  const hd = Math.min(D - 14, r.range(10, 14));
  const z0 = r.range(5.5, 8);
  const floors = r.chance(0.55) ? 2 : 1;
  const fH = 3.3;
  const H = floors * fH;
  const wallC = col(r.pick([0xf3e7d3, 0xf6dcc2, 0xfaf6ee, 0xf2e2a8, 0xe9d2c0, 0xd8e6e8, 0xf4d1c9]));
  const x0 = -hw / 2 + r.range(-1.5, 1.5);
  const poly = rectPoly(x0, z0, x0 + hw, z0 + hd);
  const f = baseFacade(ctx, { floorH: fH, bayW: 3.0, winW: 1.25, winH: 1.7, groundH: 0, topH: H, frame: 0, lit: 0.7, blinds: 0.8 });
  const fb = lot.b(ctx, 'facade');
  facadeLoop(fb, poly, 0, H, 0, () => ({ f, c: wallC }));
  fb.setMatrix(null);
  lot.collide(ctx, x0, z0, x0 + hw, z0 + hd, H + 3);
  const roof = lot.b(ctx, 'terracotta');
  roof.setColor([1, 1, 1]);
  const ov = 0.6;
  hipRoof(roof, x0 - ov, z0 - ov, x0 + hw + ov, z0 + hd + ov, H - 0.05, (r.range(22, 28) * Math.PI) / 180);
  // fascia/soffit
  const t = lot.b(ctx, 'trim');
  t.setColor(col(0xf7f4ec));
  t.box(x0 + hw / 2, H - 0.3, z0 + hd / 2, hw + ov * 2, 0.25, hd + ov * 2, { top: false, bottom: true });
  // garage wing
  if (W - hw > 9 && r.chance(0.7)) {
    const gw = 6.5,
      gd = 7;
    const gx = x0 + hw + 0.01 + gw / 2 > W / 2 - 1 ? x0 - gw / 2 - 0.01 : x0 + hw + gw / 2;
    const gp = rectPoly(gx - gw / 2, z0 + 1, gx + gw / 2, z0 + 1 + gd);
    const gf = baseFacade(ctx, { style: STYLE.PLAIN, topH: 3.2 });
    const gb = lot.b(ctx, 'facade');
    facadeLoop(gb, gp, 0, 3.2, 0, () => ({ f: gf, c: wallC }));
    gb.setMatrix(null);
    hipRoof(roof, gx - gw / 2 - 0.4, z0 + 0.6, gx + gw / 2 + 0.4, z0 + 1.4 + gd, 3.15, 0.4);
    // garage door
    const m = lot.b(ctx, 'paint');
    m.setColor(col(0xeeeeea));
    m.box(gx, 0, z0 + 0.98, gw - 1.6, 2.4, 0.06);
    lot.collide(ctx, gx - gw / 2, z0 + 1, gx + gw / 2, z0 + 1 + gd, 4);
    // driveway
    lot.b(ctx, 'pavers').box(gx, -0.04, (z0 + 1) / 2, gw - 1, 0.06, z0 + 1);
  }
  // front door + porch arch
  t.setColor(wallC.clone().multiplyScalar(0.95));
  t.box(x0 + hw / 2, 0, z0 - 0.6, 3.2, 0.15, 1.2);
  const door = lot.b(ctx, 'wood');
  door.setColor(col(0x5a3a22));
  door.box(x0 + hw / 2, 0.15, z0 - 0.03, 1.2, 2.3, 0.06);
  // garden wall along the street with gate gap
  t.setColor(wallC);
  const gh = 1.2;
  t.box(-W / 4 - 1, 0, 0.3, W / 2 - 2.6, gh, 0.3);
  t.box(W / 4 + 1, 0, 0.3, W / 2 - 2.6, gh, 0.3);
  t.setColor(col(0xf5f1e6));
  t.box(-W / 4 - 1, gh, 0.3, W / 2 - 2.5, 0.08, 0.38);
  t.box(W / 4 + 1, gh, 0.3, W / 2 - 2.5, 0.08, 0.38);
  lot.collide(ctx, -W / 2 + 0.2, 0.15, -2.2, 0.45, gh, 'wall');
  lot.collide(ctx, 2.2, 0.15, W / 2 - 0.2, 0.45, gh, 'wall');
  // pool in the back garden
  if (D - (z0 + hd) > 7) {
    const [px, pz] = lot.toWorld(r.range(-W / 4, W / 4), z0 + hd + (D - z0 - hd) / 2);
    ctx.anchors.pools.push({ x: px, z: pz, w: Math.min(9, W - 8), d: 4, rot: lot.theta });
  }
  // palms & hedges
  const np = r.int(1, 3);
  for (let i = 0; i < np; i++) {
    const [px, pz] = lot.toWorld(r.range(-W / 2 + 1.5, W / 2 - 1.5), r.range(1.5, z0 - 1.2));
    ctx.anchors.palms.push({ x: px, z: pz, kind: r.int(0, 2), h: r.range(6, 12) });
  }
  const [hx, hz] = lot.toWorld(0, D - 0.6);
  ctx.anchors.hedges.push({ x: hx, z: hz, w: W - 1, d: 1.1, h: 2.2, rot: lot.theta });
  if (r.chance(0.5)) {
    const [tx, tz] = lot.toWorld(r.chance(0.5) ? -W / 2 + 3 : W / 2 - 3, D - 5);
    ctx.anchors.trees.push({ x: tx, z: tz, s: r.range(0.8, 1.2) });
  }
  const [lx, lz] = lot.toWorld(0, z0 - 0.4);
  ctx.anchors.lights.push({ x: lx, y: lot.oy + 2.4, z: lz, color: col(0xffc58a), r: 5 });
}

// ---------------------------------------------------------------------------
// Bayfront modern mansion with cantilevers, glass walls, pool and dock
// ---------------------------------------------------------------------------
export function mansion(ctx: Ctx, lot: Lot) {
  const r = ctx.rng;
  const W = lot.W,
    D = lot.D;
  const z0 = 8;
  const w1 = Math.min(W - 6, r.range(20, 28)),
    d1 = Math.min(D - 22, r.range(14, 18));
  const white = col(0xf4f4f1);
  const gf = baseFacade(ctx, { style: STYLE.CURTAIN, floorH: 3.6, bayW: 2.2, winW: 2.2, winH: 3.6, groundH: 0, topH: 3.5, frame: 3, glass: 0, lit: 0.85, blinds: 0.2 });
  const p1 = rectPoly(-w1 / 2, z0, w1 / 2, z0 + d1);
  const fb = lot.b(ctx, 'facade');
  facadeLoop(fb, p1, 0, 3.6, 0, () => ({ f: gf, c: white }));
  // upper box, cantilevered towards the bay
  const w2 = w1 * r.range(0.7, 0.95),
    d2 = d1 + 3;
  const ox = r.range(-3, 3);
  const p2 = rectPoly(ox - w2 / 2, z0 + 2, ox + w2 / 2, z0 + 2 + d2);
  const uf = baseFacade(ctx, { style: STYLE.RIBBON, floorH: 3.4, bayW: 3, winW: 3, winH: 2.0, groundH: 0, topH: 3.3, frame: 3, glass: 0, lit: 0.8, blinds: 0.3 });
  fb.setMatrix(lot.m.clone().multiply(new THREE.Matrix4().makeTranslation(0, 3.6, 0)));
  facadeLoop(fb, p2, 0, 3.4, 0, () => ({ f: uf, c: white }));
  fb.setMatrix(null);
  const t = lot.b(ctx, 'trim');
  t.setColor(white);
  slab(t, insetPoly(p1, -0.6), 3.5, 0.3);
  slab(t, insetPoly(p2, -0.9), 7.0, 0.35);
  lot.collide(ctx, -w1 / 2, z0, w1 / 2, z0 + d1, 8);
  // pool & deck on the bay side
  const deckZ = z0 + d1 + 2;
  const deck = lot.b(ctx, 'wood');
  deck.setColor(col(0x8a6a4a));
  deck.box(0, 0, deckZ + (D - deckZ) / 2, W - 4, 0.08, D - deckZ - 1);
  const [px, pz] = lot.toWorld(r.range(-4, 4), deckZ + 4.5);
  ctx.anchors.pools.push({ x: px, z: pz, w: Math.min(14, W - 10), d: 4.5, rot: lot.theta });
  // dock into the bay
  const [dx, dz] = lot.toWorld(r.range(-W / 4, W / 4), D);
  ctx.anchors.docks.push({ x: dx, z: dz, rot: lot.theta, len: r.range(14, 22) });
  for (let i = 0; i < 3; i++) {
    const [qx, qz] = lot.toWorld(r.range(-W / 2 + 2, W / 2 - 2), r.range(1.5, 6));
    ctx.anchors.palms.push({ x: qx, z: qz, kind: r.int(0, 1), h: r.range(8, 13) });
  }
  const [hx, hz] = lot.toWorld(0, 0.8);
  ctx.anchors.hedges.push({ x: hx, z: hz, w: W - 7, d: 1.2, h: 2.4, rot: lot.theta });
  const [lx, lz] = lot.toWorld(0, z0 - 0.5);
  ctx.anchors.lights.push({ x: lx, y: lot.oy + 3, z: lz, color: col(0xffd2a0), r: 8 });
}

export function pavilion(ctx: Ctx, lot: Lot) {
  // glass restaurant pavilion with a floating roof (marina / park)
  const W = lot.W,
    D = lot.D;
  // groundH covers the whole height so the glass shows a furnished shop interior
  const gf = baseFacade(ctx, { style: STYLE.CURTAIN, floorH: 4.2, bayW: 2.4, winW: 2.4, winH: 4.2, groundH: 4.2, topH: 4.2, frame: 2, glass: 0, lit: 0.95, blinds: 0.0 });
  const p = rectPoly(-W / 2, 2, W / 2, D - 2, [3, 3, 3, 3], 6);
  const fb = lot.b(ctx, 'facade');
  facadeLoop(fb, p, 0, 4.2, 0, () => ({ f: gf, c: col(0xffffff) }));
  fb.setMatrix(null);
  const t = lot.b(ctx, 'trim');
  t.setColor(col(0xfafaf7));
  slab(t, insetPoly(p, -2.5), 4.2, 0.45);
  lot.collide(ctx, -W / 2, 2, W / 2, D - 2, 5);
  const n = lot.b(ctx, 'neon');
  n.setColor(col(0xffe0b0).multiplyScalar(2.5));
  const out = insetPoly(p, -2.45);
  for (let i = 0; i < out.length; i++) {
    const a = out[i],
      b = out[(i + 1) % out.length];
    neonTube(n, V(a[0], 4.15, a[1]), V(b[0], 4.15, b[1]), 0.03);
  }
}

export { ensureClockwise };
