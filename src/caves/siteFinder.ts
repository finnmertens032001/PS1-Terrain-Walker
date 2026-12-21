/**
 * Cave entrance site validation and spatial hazard index (roads, buildings, water, slope).
 * Pure TypeScript — zero Three.js dependencies.
 */

import { latLonToWorld } from '../core/geo';
import { clamp, radToDeg } from '../core/math';
import type { WorldData } from '../worldBake/types';
import { sampleWorldNormal } from '../worldCells/cellSlicer';
import {
  CAVE_BUILDING_CLEARANCE_M,
  CAVE_ENTRANCE_SLOPE_MAX_DEG,
  CAVE_ENTRANCE_SLOPE_MIN_DEG,
  CAVE_ROAD_CLEARANCE_M,
  CAVE_SITE_SEARCH_RINGS,
  CAVE_SITE_SEARCH_SAMPLES,
  CAVE_SITE_SEARCH_STEP_M,
  CAVE_WATER_CLEARANCE_M,
} from './constants';

interface Seg2D {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  pad: number;
}

interface Box2D {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

const HAZARD_CELL_M = 128;

function distSqToSegment(px: number, pz: number, s: Seg2D): number {
  const abx = s.bx - s.ax;
  const abz = s.bz - s.az;
  const lenSq = abx * abx + abz * abz;
  let t = 0;
  if (lenSq > 1e-6) {
    t = clamp(((px - s.ax) * abx + (pz - s.az) * abz) / lenSq, 0, 1);
  }
  const dx = px - (s.ax + abx * t);
  const dz = pz - (s.az + abz * t);
  return dx * dx + dz * dz;
}

function cellKey(cx: number, cz: number): number {
  // Pack signed cell coords into a safe JS integer (fits worlds up to ±5000 km)
  return (cx + 16384) * 32768 + (cz + 16384);
}

/** Fast world-space hazard index for avoiding roads and buildings at cave entrances. */
export class CaveSiteIndex {
  private readonly world: WorldData;
  private readonly roadBuckets = new Map<number, Seg2D[]>();
  private readonly bldgBuckets = new Map<number, Box2D[]>();

  constructor(
    world: WorldData,
    roadClearanceM = CAVE_ROAD_CLEARANCE_M,
    buildingClearanceM = CAVE_BUILDING_CLEARANCE_M,
  ) {
    this.world = world;
    const origin = world.origin;

    for (const tile of world.tiles) {
      for (const road of tile.features.roads) {
        const pts = road.points;
        for (let i = 0; i < pts.length - 1; i++) {
          const a = latLonToWorld(pts[i].lat, pts[i].lon, origin);
          const b = latLonToWorld(pts[i + 1].lat, pts[i + 1].lon, origin);
          const seg: Seg2D = { ax: a.x, az: a.z, bx: b.x, bz: b.z, pad: roadClearanceM };
          const minCx = Math.floor((Math.min(a.x, b.x) - roadClearanceM) / HAZARD_CELL_M);
          const maxCx = Math.floor((Math.max(a.x, b.x) + roadClearanceM) / HAZARD_CELL_M);
          const minCz = Math.floor((Math.min(a.z, b.z) - roadClearanceM) / HAZARD_CELL_M);
          const maxCz = Math.floor((Math.max(a.z, b.z) + roadClearanceM) / HAZARD_CELL_M);
          for (let cz = minCz; cz <= maxCz; cz++) {
            for (let cx = minCx; cx <= maxCx; cx++) {
              const k = cellKey(cx, cz);
              let list = this.roadBuckets.get(k);
              if (!list) {
                list = [];
                this.roadBuckets.set(k, list);
              }
              list.push(seg);
            }
          }
        }
      }

      for (const bldg of tile.features.buildings) {
        if (bldg.polygon.length === 0) continue;
        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        for (const p of bldg.polygon) {
          const w = latLonToWorld(p.lat, p.lon, origin);
          if (w.x < minX) minX = w.x;
          if (w.x > maxX) maxX = w.x;
          if (w.z < minZ) minZ = w.z;
          if (w.z > maxZ) maxZ = w.z;
        }
        const box: Box2D = {
          minX: minX - buildingClearanceM,
          maxX: maxX + buildingClearanceM,
          minZ: minZ - buildingClearanceM,
          maxZ: maxZ + buildingClearanceM,
        };
        const minCx = Math.floor(box.minX / HAZARD_CELL_M);
        const maxCx = Math.floor(box.maxX / HAZARD_CELL_M);
        const minCz = Math.floor(box.minZ / HAZARD_CELL_M);
        const maxCz = Math.floor(box.maxZ / HAZARD_CELL_M);
        for (let cz = minCz; cz <= maxCz; cz++) {
          for (let cx = minCx; cx <= maxCx; cx++) {
            const k = cellKey(cx, cz);
            let list = this.bldgBuckets.get(k);
            if (!list) {
              list = [];
              this.bldgBuckets.set(k, list);
            }
            list.push(box);
          }
        }
      }
    }
  }

  private sampleWaterRaw(wx: number, wz: number): boolean {
    const b = this.world.worldBounds;
    if (wx < b.minX || wx > b.maxX || wz < b.minZ || wz > b.maxZ) return true;
    const tileSizeM = this.world.origin.tileSizeM;
    const fx = (wx - b.minX) / tileSizeM;
    const fz = (wz - b.minZ) / tileSizeM;
    const gx = clamp(Math.floor(fx), 0, this.world.gridSize - 1);
    const gy = clamp(Math.floor(fz), 0, this.world.gridSize - 1);
    const tile = this.world.tiles[gy * this.world.gridSize + gx];
    if (!tile) return true;
    const wm = tile.waterMask;
    const px = clamp(Math.floor((fx - gx) * wm.width), 0, wm.width - 1);
    const py = clamp(Math.floor((fz - gy) * wm.height), 0, wm.height - 1);
    return wm.data[py * wm.width + px] > 0;
  }

  isNearWater(wx: number, wz: number, clearanceM = CAVE_WATER_CLEARANCE_M): boolean {
    if (this.sampleWaterRaw(wx, wz)) return true;
    if (clearanceM <= 0) return false;
    const d = clearanceM;
    const diag = d * 0.7071;
    return (
      this.sampleWaterRaw(wx + d, wz) ||
      this.sampleWaterRaw(wx - d, wz) ||
      this.sampleWaterRaw(wx, wz + d) ||
      this.sampleWaterRaw(wx, wz - d) ||
      this.sampleWaterRaw(wx + diag, wz + diag) ||
      this.sampleWaterRaw(wx - diag, wz + diag) ||
      this.sampleWaterRaw(wx + diag, wz - diag) ||
      this.sampleWaterRaw(wx - diag, wz - diag)
    );
  }

  isNearRoadOrBuilding(wx: number, wz: number): boolean {
    const cx = Math.floor(wx / HAZARD_CELL_M);
    const cz = Math.floor(wz / HAZARD_CELL_M);
    const k = cellKey(cx, cz);

    const roads = this.roadBuckets.get(k);
    if (roads) {
      for (let i = 0; i < roads.length; i++) {
        const s = roads[i];
        if (distSqToSegment(wx, wz, s) <= s.pad * s.pad) return true;
      }
    }

    const bldgs = this.bldgBuckets.get(k);
    if (bldgs) {
      for (let i = 0; i < bldgs.length; i++) {
        const b = bldgs[i];
        if (wx >= b.minX && wx <= b.maxX && wz >= b.minZ && wz <= b.maxZ) return true;
      }
    }

    return false;
  }

  evaluateSlope(
    wx: number,
    wz: number,
  ): { slopeDeg: number; nx: number; ny: number; nz: number } {
    const n = sampleWorldNormal(this.world, wx, wz, 1, 8);
    const slopeDeg = radToDeg(Math.acos(clamp(n.ny, -1, 1)));
    return { slopeDeg, nx: n.nx, ny: n.ny, nz: n.nz };
  }

  isInsideBorderMargin(wx: number, wz: number, borderMarginM: number): boolean {
    const wb = this.world.worldBounds;
    return (
      wx >= wb.minX + borderMarginM &&
      wx <= wb.maxX - borderMarginM &&
      wz >= wb.minZ + borderMarginM &&
      wz <= wb.maxZ - borderMarginM
    );
  }

  /** Tests whether (wx, wz) is a valid hillside cave entrance site. */
  validateSite(
    wx: number,
    wz: number,
    borderMarginM: number,
    minSlopeDeg = CAVE_ENTRANCE_SLOPE_MIN_DEG,
    maxSlopeDeg = CAVE_ENTRANCE_SLOPE_MAX_DEG,
  ): { valid: boolean; slopeDeg: number; nx: number; ny: number; nz: number } | null {
    if (!this.isInsideBorderMargin(wx, wz, borderMarginM)) return null;
    if (this.isNearWater(wx, wz)) return null;
    if (this.isNearRoadOrBuilding(wx, wz)) return null;
    const s = this.evaluateSlope(wx, wz);
    if (s.slopeDeg < minSlopeDeg || s.slopeDeg > maxSlopeDeg) return null;
    return { valid: true, ...s };
  }

  /**
   * Checks the target point first, then searches expanding rings nearby
   * to find a valid hillside entrance site inside world border margins.
   */
  findNearestValidSite(
    targetX: number,
    targetZ: number,
    borderMarginM: number,
    angleOffsetRad: number,
    rings = CAVE_SITE_SEARCH_RINGS,
    samplesPerRing = CAVE_SITE_SEARCH_SAMPLES,
    stepM = CAVE_SITE_SEARCH_STEP_M,
  ): { x: number; z: number; slopeDeg: number; nx: number; ny: number; nz: number } | null {
    const direct = this.validateSite(targetX, targetZ, borderMarginM);
    if (direct) return { x: targetX, z: targetZ, ...direct };

    for (let r = 1; r <= rings; r++) {
      const dist = r * stepM;
      for (let i = 0; i < samplesPerRing; i++) {
        const ang = angleOffsetRad + (i / samplesPerRing) * Math.PI * 2;
        const cx = targetX + Math.cos(ang) * dist;
        const cz = targetZ + Math.sin(ang) * dist;
        const hit = this.validateSite(cx, cz, borderMarginM);
        if (hit) return { x: cx, z: cz, ...hit };
      }
    }

    return null;
  }
}
