/**
 * Fast spatial-indexed smooth-min signed distance field for cave carving.
 * caveCarve(x, y, z) returns positive meters inside a cave void and EXACTLY 0
 * outside every CaveSystem's AABB bounds.
 * Pure TypeScript — zero Three.js dependencies.
 */

import { clamp } from '../core/math';
import {
  CAVE_NOISE_AMP_M,
  CAVE_NOISE_FREQ,
  CAVE_SMOOTH_MIN_K,
  CAVE_SPATIAL_CELL_M,
} from './constants';
import { caveWallNoise3D } from './noise3d';
import {
  pointInAabb,
  type CaveChamber,
  type CaveEntrance,
  type CaveSystem,
  type CaveWorldData,
} from './types';

interface CapsuleSeg {
  ax: number;
  ay: number;
  az: number;
  ar: number;
  bx: number;
  by: number;
  bz: number;
  br: number;
  abx: number;
  aby: number;
  abz: number;
  invLenSq: number;
}

interface EllipsoidPrim {
  cx: number;
  cy: number;
  cz: number;
  invRx: number;
  invRy: number;
  invRz: number;
  cosY: number;
  sinY: number;
  minAxis: number;
}

interface CellBucket {
  segs: CapsuleSeg[];
  chambers: EllipsoidPrim[];
}

const SYSTEM_GRID_CELL_M = 256;

function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0.0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

function pack3D(cx: number, cy: number, cz: number): string {
  return `${cx},${cy},${cz}`;
}

function pack2D(cx: number, cz: number): number {
  return (cx + 16384) * 32768 + (cz + 16384);
}

function capsuleSignedDist(px: number, py: number, pz: number, s: CapsuleSeg): number {
  const apx = px - s.ax;
  const apy = py - s.ay;
  const apz = pz - s.az;
  const t =
    s.invLenSq > 0
      ? clamp((apx * s.abx + apy * s.aby + apz * s.abz) * s.invLenSq, 0, 1)
      : 0;
  const dx = apx - s.abx * t;
  const dy = apy - s.aby * t;
  const dz = apz - s.abz * t;
  const r = s.ar + (s.br - s.ar) * t;
  return Math.sqrt(dx * dx + dy * dy + dz * dz) - r;
}

function ellipsoidSignedDist(px: number, py: number, pz: number, e: EllipsoidPrim): number {
  const lx = px - e.cx;
  const ly = py - e.cy;
  const lz = pz - e.cz;
  const rx = (lx * e.cosY - lz * e.sinY) * e.invRx;
  const ry = ly * e.invRy;
  const rz = (lx * e.sinY + lz * e.cosY) * e.invRz;
  const len = Math.sqrt(rx * rx + ry * ry + rz * rz);
  return (len - 1.0) * e.minAxis;
}

function chamberToPrim(c: CaveChamber): EllipsoidPrim {
  return {
    cx: c.center.x,
    cy: c.center.y,
    cz: c.center.z,
    invRx: 1 / Math.max(0.5, c.rx),
    invRy: 1 / Math.max(0.5, c.ry),
    invRz: 1 / Math.max(0.5, c.rz),
    cosY: Math.cos(-c.yaw),
    sinY: Math.sin(-c.yaw),
    minAxis: Math.min(c.rx, c.ry, c.rz),
  };
}

/**
 * Spatial-grid accelerated SDF evaluator for all cave systems in a world.
 */
export class CaveCarveField {
  readonly data: CaveWorldData;
  private readonly cellSize: number;
  private readonly smoothK: number;
  private readonly noiseAmp: number;
  private readonly noiseFreq: number;
  private readonly buckets = new Map<string, CellBucket>();
  private readonly sysGrid = new Map<number, CaveSystem[]>();

  constructor(
    data: CaveWorldData,
    cellSize = CAVE_SPATIAL_CELL_M,
    smoothK = CAVE_SMOOTH_MIN_K,
    noiseAmp = CAVE_NOISE_AMP_M,
    noiseFreq = CAVE_NOISE_FREQ,
  ) {
    this.data = data;
    this.cellSize = cellSize;
    this.smoothK = smoothK;
    this.noiseAmp = noiseAmp;
    this.noiseFreq = noiseFreq;

    const pad = smoothK + noiseAmp + 1.0;

    for (const sys of data.systems) {
      // Coarse XZ system index for instant reject when outside all system bounds
      const sx0 = Math.floor(sys.bounds.minX / SYSTEM_GRID_CELL_M);
      const sx1 = Math.floor(sys.bounds.maxX / SYSTEM_GRID_CELL_M);
      const sz0 = Math.floor(sys.bounds.minZ / SYSTEM_GRID_CELL_M);
      const sz1 = Math.floor(sys.bounds.maxZ / SYSTEM_GRID_CELL_M);
      for (let gz = sz0; gz <= sz1; gz++) {
        for (let gx = sx0; gx <= sx1; gx++) {
          const k = pack2D(gx, gz);
          let arr = this.sysGrid.get(k);
          if (!arr) {
            arr = [];
            this.sysGrid.set(k, arr);
          }
          arr.push(sys);
        }
      }

      // Fine 3D grid for tube capsule segments
      for (const tube of sys.tubes) {
        const pts = tube.points;
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i];
          const b = pts[i + 1];
          const abx = b.x - a.x;
          const aby = b.y - a.y;
          const abz = b.z - a.z;
          const lenSq = abx * abx + aby * aby + abz * abz;
          const seg: CapsuleSeg = {
            ax: a.x, ay: a.y, az: a.z, ar: a.r,
            bx: b.x, by: b.y, bz: b.z, br: b.r,
            abx, aby, abz,
            invLenSq: lenSq > 1e-6 ? 1 / lenSq : 0,
          };
          const maxR = Math.max(a.r, b.r) + pad;
          this.insertSeg(seg, Math.min(a.x, b.x) - maxR, Math.max(a.x, b.x) + maxR,
            Math.min(a.y, b.y) - maxR, Math.max(a.y, b.y) + maxR,
            Math.min(a.z, b.z) - maxR, Math.max(a.z, b.z) + maxR);
        }
      }

      // Fine 3D grid for cavern chambers
      for (const ch of sys.chambers) {
        const prim = chamberToPrim(ch);
        const hx = Math.max(ch.rx, ch.rz) + pad;
        const hy = ch.ry + pad;
        this.insertChamber(prim, ch.center.x - hx, ch.center.x + hx,
          ch.center.y - hy, ch.center.y + hy, ch.center.z - hx, ch.center.z + hx);
      }
    }
  }

  private insertSeg(
    seg: CapsuleSeg,
    minX: number, maxX: number,
    minY: number, maxY: number,
    minZ: number, maxZ: number,
  ): void {
    const cs = this.cellSize;
    const x0 = Math.floor(minX / cs);
    const x1 = Math.floor(maxX / cs);
    const y0 = Math.floor(minY / cs);
    const y1 = Math.floor(maxY / cs);
    const z0 = Math.floor(minZ / cs);
    const z1 = Math.floor(maxZ / cs);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const k = pack3D(cx, cy, cz);
          let b = this.buckets.get(k);
          if (!b) {
            b = { segs: [], chambers: [] };
            this.buckets.set(k, b);
          }
          b.segs.push(seg);
        }
      }
    }
  }

  private insertChamber(
    prim: EllipsoidPrim,
    minX: number, maxX: number,
    minY: number, maxY: number,
    minZ: number, maxZ: number,
  ): void {
    const cs = this.cellSize;
    const x0 = Math.floor(minX / cs);
    const x1 = Math.floor(maxX / cs);
    const y0 = Math.floor(minY / cs);
    const y1 = Math.floor(maxY / cs);
    const z0 = Math.floor(minZ / cs);
    const z1 = Math.floor(maxZ / cs);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const k = pack3D(cx, cy, cz);
          let b = this.buckets.get(k);
          if (!b) {
            b = { segs: [], chambers: [] };
            this.buckets.set(k, b);
          }
          b.chambers.push(prim);
        }
      }
    }
  }

  /** Fast check: is (x, z) horizontally inside any cave system's AABB? */
  isNearAnySystemXZ(x: number, z: number): boolean {
    const list = this.sysGrid.get(pack2D(Math.floor(x / SYSTEM_GRID_CELL_M), Math.floor(z / SYSTEM_GRID_CELL_M)));
    if (!list) return false;
    for (let i = 0; i < list.length; i++) {
      const b = list[i].bounds;
      if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) return true;
    }
    return false;
  }

  /** Fast check: is (x, y, z) inside any cave system's 3D AABB? */
  isInsideAnySystemBounds(x: number, y: number, z: number): boolean {
    const list = this.sysGrid.get(pack2D(Math.floor(x / SYSTEM_GRID_CELL_M), Math.floor(z / SYSTEM_GRID_CELL_M)));
    if (!list) return false;
    for (let i = 0; i < list.length; i++) {
      if (pointInAabb(x, y, z, list[i].bounds)) return true;
    }
    return false;
  }

  /**
   * Returns signed distance (meters) to the organic cave void surface:
   *   negative = INSIDE cave void (open air),
   *   positive = OUTSIDE cave wall (solid rock, capped at `maxDist` = 16 m).
   * Guaranteed to return `maxDist` outside every system's AABB bounds.
   */
  caveSignedDistance(x: number, y: number, z: number, maxDist = 16): number {
    if (!this.isInsideAnySystemBounds(x, y, z)) return maxDist;

    const cs = this.cellSize;
    const bucket = this.buckets.get(
      pack3D(Math.floor(x / cs), Math.floor(y / cs), Math.floor(z / cs)),
    );
    if (!bucket) return maxDist;

    let d = Infinity;
    const segs = bucket.segs;
    for (let i = 0; i < segs.length; i++) {
      const sd = capsuleSignedDist(x, y, z, segs[i]);
      d = d === Infinity ? sd : smin(d, sd, this.smoothK);
    }

    const chambers = bucket.chambers;
    for (let i = 0; i < chambers.length; i++) {
      const cd = ellipsoidSignedDist(x, y, z, chambers[i]);
      d = d === Infinity ? cd : smin(d, cd, this.smoothK);
    }

    if (d === Infinity || d >= maxDist + this.noiseAmp) return maxDist;

    const n = caveWallNoise3D(
      x * this.noiseFreq,
      y * this.noiseFreq,
      z * this.noiseFreq,
      this.data.seed,
    );
    const displaced = d + n * this.noiseAmp;
    return displaced < maxDist ? displaced : maxDist;
  }

  /**
   * Returns positive carve depth (meters) inside a cave void, and EXACTLY 0
   * outside every system's bounds or outside all carved shapes.
   */
  caveCarve(x: number, y: number, z: number): number {
    const d = this.caveSignedDistance(x, y, z, this.noiseAmp + 1);
    return d < 0 ? -d : 0;
  }
}

/** Creates a standalone caveCarve(x, y, z) function backed by a spatial grid. */
export function createCaveCarveQuery(data: CaveWorldData): (x: number, y: number, z: number) => number {
  const field = new CaveCarveField(data);
  return (x: number, y: number, z: number) => field.caveCarve(x, y, z);
}

/** Finds the nearest cave entrance horizontally to (x, z), or null if none exist. */
export function findNearestCaveEntrance(
  data: CaveWorldData,
  x: number,
  z: number,
): { entrance: CaveEntrance; distM: number } | null {
  let best: CaveEntrance | null = null;
  let bestDistSq = Infinity;
  for (const sys of data.systems) {
    for (const e of sys.entrances) {
      const dx = e.position.x - x;
      const dz = e.position.z - z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = e;
      }
    }
  }
  return best ? { entrance: best, distM: Math.sqrt(bestDistSq) } : null;
}

/** Collects all entrances across all cave systems into a flat list. */
export function getAllCaveEntrances(data: CaveWorldData): CaveEntrance[] {
  const out: CaveEntrance[] = [];
  for (const sys of data.systems) {
    for (const e of sys.entrances) out.push(e);
  }
  return out;
}
