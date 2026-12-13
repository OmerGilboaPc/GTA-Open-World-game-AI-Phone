// Art-directed plan of the "South Shore" district of Solana Bay, a barrier
// island modelled on Miami Beach: Atlantic beach to the east, the Art Deco
// strip on Ocean Drive, Collins Avenue hotels, a commercial spine, residential
// streets, luxury homes on the bay to the west and a marina at the south tip.
//
// Coordinates: metres, +X = east, +Z = south, Y up. Sea level is SEA_LEVEL.

import { clamp, fbm2, smoothstep } from '../core/math';

export const SEA_LEVEL = -0.6;
export const CURB_H = 0.15;

export interface Road {
  id: number;
  name: string;
  /** 'ns' runs along Z (fixed X), 'ew' runs along X (fixed Z). */
  dir: 'ns' | 'ew';
  c: number;
  from: number;
  to: number;
  width: number;
  /** Lanes per direction. */
  lanes: number;
  parking: boolean;
  speed: number;
}

export type Zone =
  | 'deco'
  | 'collins'
  | 'commercial'
  | 'towers'
  | 'residential'
  | 'park'
  | 'houses'
  | 'waterfront'
  | 'south'
  | 'plaza';

export interface Block {
  id: number;
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  zone: Zone;
  sidewalk: number;
  /** Column / row index in the grid. */
  col: number;
  row: number;
}

export interface Intersection {
  id: number;
  x: number;
  z: number;
  ns: Road;
  ew: Road;
  signal: boolean;
}

export const AVENUES = [
  { name: 'Bayshore Dr', x: -370, width: 11, lanes: 1, parking: false, speed: 13 },
  { name: 'Meridian Ave', x: -250, width: 11, lanes: 1, parking: false, speed: 13 },
  { name: 'Washington Ave', x: -125, width: 17, lanes: 2, parking: false, speed: 15 },
  { name: 'Collins Ave', x: 0, width: 17, lanes: 2, parking: false, speed: 16 },
  { name: 'Ocean Dr', x: 118, width: 14, lanes: 1, parking: true, speed: 11 },
];

export const STREETS = [
  { name: '23rd St', z: -540 },
  { name: '20th St', z: -420 },
  { name: '17th St', z: -300 },
  { name: 'Lincoln Rd', z: -180 },
  { name: '12th St', z: -60 },
  { name: '9th St', z: 60 },
  { name: '6th St', z: 180 },
  { name: '3rd St', z: 300 },
  { name: 'South Pointe Dr', z: 420 },
];

export const STREET_W = 11;
export const GRID_Z0 = STREETS[0].z;
export const GRID_Z1 = STREETS[STREETS.length - 1].z;
export const GRID_X0 = AVENUES[0].x;
export const GRID_X1 = AVENUES[AVENUES.length - 1].x;

/** Land extents of the island (before beach). */
export const LAND = { x0: -432, x1: 150, z0: -578, z1: 470 };
export const BEACH_X0 = 150;

export class CityPlan {
  roads: Road[] = [];
  blocks: Block[] = [];
  intersections: Intersection[] = [];

  constructor() {
    let id = 0;
    for (const a of AVENUES) {
      this.roads.push({
        id: id++,
        name: a.name,
        dir: 'ns',
        c: a.x,
        from: GRID_Z0 - STREET_W / 2,
        to: GRID_Z1 + STREET_W / 2,
        width: a.width,
        lanes: a.lanes,
        parking: a.parking,
        speed: a.speed,
      });
    }
    for (const s of STREETS) {
      this.roads.push({
        id: id++,
        name: s.name,
        dir: 'ew',
        c: s.z,
        from: GRID_X0 - AVENUES[0].width / 2,
        to: GRID_X1 + AVENUES[AVENUES.length - 1].width / 2,
        width: STREET_W,
        lanes: 1,
        parking: false,
        speed: 12,
      });
    }
    const ns = this.roads.filter((r) => r.dir === 'ns');
    const ew = this.roads.filter((r) => r.dir === 'ew');
    let iid = 0;
    for (const a of ns)
      for (const s of ew) {
        const major = a.lanes > 1 || s.name === 'Lincoln Rd' || s.name === '6th St';
        this.intersections.push({ id: iid++, x: a.c, z: s.c, ns: a, ew: s, signal: major || a.name === 'Ocean Dr' });
      }

    // blocks between roads
    let bid = 0;
    for (let i = 0; i < ns.length - 1; i++) {
      for (let j = 0; j < ew.length - 1; j++) {
        const x0 = ns[i].c + ns[i].width / 2;
        const x1 = ns[i + 1].c - ns[i + 1].width / 2;
        const z0 = ew[j].c + ew[j].width / 2;
        const z1 = ew[j + 1].c - ew[j + 1].width / 2;
        this.blocks.push({ id: bid++, x0, x1, z0, z1, zone: this.zoneFor(i, j), sidewalk: i === 3 ? 6 : 4.5, col: i, row: j });
      }
    }
    // west waterfront strip (bay side), split at each street
    for (let j = 0; j < ew.length - 1; j++) {
      this.blocks.push({
        id: bid++,
        x0: LAND.x0 + 2,
        x1: ns[0].c - ns[0].width / 2,
        z0: ew[j].c + ew[j].width / 2,
        z1: ew[j + 1].c - ew[j + 1].width / 2,
        zone: 'waterfront',
        sidewalk: 3,
        col: -1,
        row: j,
      });
    }
    // north promenade strip and south (marina) strip
    this.blocks.push({ id: bid++, x0: LAND.x0 + 2, x1: GRID_X1 + 7, z0: LAND.z0 + 2, z1: GRID_Z0 - STREET_W / 2, zone: 'plaza', sidewalk: 3, col: -2, row: -1 });
    this.blocks.push({ id: bid++, x0: LAND.x0 + 2, x1: GRID_X1 + 7, z0: GRID_Z1 + STREET_W / 2, z1: LAND.z1 - 2, zone: 'south', sidewalk: 4, col: -2, row: 99 });
  }

  private zoneFor(col: number, row: number): Zone {
    // col: 0 Bayshore-Meridian, 1 Meridian-Washington, 2 Washington-Collins, 3 Collins-Ocean
    if (col === 3) return 'deco';
    if (col === 2) {
      if (row <= 1) return 'towers';
      if (row === 2) return 'plaza'; // Lincoln Road mall block north side
      if (row >= 6) return 'towers';
      return 'commercial';
    }
    if (col === 1) {
      if (row === 4) return 'park';
      return 'residential';
    }
    return 'houses';
  }

  blockAt(x: number, z: number): Block | null {
    for (const b of this.blocks) if (x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1) return b;
    return null;
  }

  roadAt(x: number, z: number): Road | null {
    for (const r of this.roads) {
      const along = r.dir === 'ns' ? z : x;
      const across = r.dir === 'ns' ? x : z;
      if (along >= r.from && along <= r.to && Math.abs(across - r.c) <= r.width / 2) return r;
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// Terrain: city plateau, beach and sea floor as one analytic height function.
// ---------------------------------------------------------------------------

/** Shoreline X position along the beach (varies gently with Z). */
export function shoreX(z: number) {
  return 252 + Math.sin(z * 0.0071) * 9 + Math.sin(z * 0.023 + 1.3) * 3.5 + (fbm2(z * 0.01, 3.3, 3) - 0.5) * 8;
}

/** Height of the natural ground (sand / sea floor). City blocks sit on top. */
export function terrainHeight(x: number, z: number): number {
  // east: beach and ocean floor
  if (x > BEACH_X0 - 4) {
    const sx = shoreX(z);
    const d = x - sx; // metres seaward of the shoreline
    // dunes near the park strip
    const dune = smoothstep(BEACH_X0 + 34, BEACH_X0 + 12, x) * smoothstep(BEACH_X0 - 1, BEACH_X0 + 9, x) * (0.3 + 0.45 * fbm2(x * 0.05, z * 0.05, 3));
    let h: number;
    if (d < 0) {
      // dry beach: gentle slope down to the water line
      const t = clamp(-d / (sx - BEACH_X0), 0, 1);
      h = SEA_LEVEL + 0.05 + Math.pow(t, 0.8) * 0.7 + dune;
    } else {
      h = SEA_LEVEL + 0.05 - d * 0.045 - Math.max(0, d - 40) * 0.05 - Math.max(0, d - 160) * 0.06;
      // sandbar
      h += Math.exp(-Math.pow((d - 55) / 14, 2)) * 0.9;
    }
    // ripples / irregularity
    h += (fbm2(x * 0.03, z * 0.03, 3) - 0.5) * 0.25 * smoothstep(-5, 20, d);
    // south & north ends of the beach drop into channels
    const endFade = smoothstep(LAND.z1 + 40, LAND.z1 + 5, z) * smoothstep(LAND.z0 - 40, LAND.z0 - 5, z);
    return h * endFade + (SEA_LEVEL - 6) * (1 - endFade);
  }
  // inside the land plateau
  if (x >= LAND.x0 && x <= BEACH_X0 && z >= LAND.z0 && z <= LAND.z1) return 0;
  // bay / channels: sea floor
  const dx = Math.max(LAND.x0 - x, 0, x - BEACH_X0);
  const dz = Math.max(LAND.z0 - z, 0, z - LAND.z1);
  const d = Math.hypot(dx, dz);
  return SEA_LEVEL - 2.5 - Math.min(d * 0.05, 4);
}

/** Bounds of all terrain we render (heightfield + water). */
export const WORLD = { x0: -1200, x1: 1400, z0: -1400, z1: 1400 };
