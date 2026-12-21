/**
 * Pure XZ triangle-vs-region (oriented mouth footprint OBB or circular shaft disc)
 * hole overlap math and removed-area bounding box helpers.
 * ZERO Three.js or DOM imports (fully unit-testable in Node).
 */

import {
  CAVE_HOLE_RADIUS_PAD_M,
  CAVE_THROAT_FADE_PAD_M,
  CAVE_THROAT_OUTWARD_EXT_M,
} from './constants';
import { buildEntrancePortal, getPortalFootprintXZ } from './portal';
import type { CaveEntrance, CaveVec3 } from './types';

export interface HoleBoundsXZ {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface MouthFootprintObbXZ {
  kind: 'obb';
  cx: number;
  cz: number;
  /** Unit axis pointing inward along the throat direction. */
  ux: number;
  uz: number;
  halfLen: number;
  halfWidth: number;
}

export interface MouthFootprintDiscXZ {
  kind: 'disc';
  cx: number;
  cz: number;
  radius: number;
}

export type MouthFootprintXZ = MouthFootprintObbXZ | MouthFootprintDiscXZ;

export interface EntranceThroatSpec {
  start: CaveVec3;
  end: CaveVec3;
  dirX: number;
  dirZ: number;
  length: number;
  halfWidth: number;
  halfHeight: number;
}

/**
 * Resolves a hillside entrance's throat geometry cleanly (supports older cached
 * CaveEntrance objects lacking explicit throat fields).
 */
export function resolveEntranceThroat(e: CaveEntrance): EntranceThroatSpec {
  const rawLen = Math.hypot(e.dir.x, e.dir.z);
  const dirX = rawLen > 1e-4 ? e.dir.x / rawLen : 1;
  const dirZ = rawLen > 1e-4 ? e.dir.z / rawLen : 0;
  const halfWidth = (e.mouthWidthM ?? Math.max(5.0, e.radius * 2.1)) * 0.5;
  const halfHeight = (e.mouthHeightM ?? Math.max(3.2, e.radius * 1.15)) * 0.5;

  const start: CaveVec3 = e.throatStart ?? {
    x: e.position.x - dirX * CAVE_THROAT_OUTWARD_EXT_M,
    y: e.position.y + halfHeight * 0.45,
    z: e.position.z - dirZ * CAVE_THROAT_OUTWARD_EXT_M,
  };
  const end: CaveVec3 = e.throatEnd ?? {
    x: e.position.x + dirX * 16.0,
    y: e.position.y + halfHeight * 0.35,
    z: e.position.z + dirZ * 16.0,
  };
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const length = Math.max(1e-3, Math.hypot(dx, dz));
  return {
    start,
    end,
    dirX: dx / length,
    dirZ: dz / length,
    length,
    halfWidth,
    halfHeight,
  };
}

function distSqToSegment2D(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  let t = 0;
  if (lenSq > 1e-12) {
    t = ((px - ax) * abx + (pz - az) * abz) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const dx = px - (ax + abx * t);
  const dz = pz - (az + abz * t);
  return dx * dx + dz * dz;
}

function pointInTriangleXZ(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
): boolean {
  const d1 = (px - bx) * (az - bz) - (ax - bx) * (pz - bz);
  const d2 = (px - cx) * (bz - cz) - (bx - cx) * (pz - cz);
  const d3 = (px - ax) * (cz - az) - (cx - ax) * (pz - az);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

/**
 * Exact 2D (XZ) triangle-vs-circle intersection test.
 */
export function triangleIntersectsCircleXZ(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  px: number,
  pz: number,
  radius: number,
): boolean {
  const r = Math.max(0, radius);
  const rSq = r * r;

  const dax = ax - px;
  const daz = az - pz;
  if (dax * dax + daz * daz <= rSq) return true;
  const dbx = bx - px;
  const dbz = bz - pz;
  if (dbx * dbx + dbz * dbz <= rSq) return true;
  const dcx = cx - px;
  const dcz = cz - pz;
  if (dcx * dcx + dcz * dcz <= rSq) return true;

  if (pointInTriangleXZ(px, pz, ax, az, bx, bz, cx, cz)) return true;

  if (distSqToSegment2D(px, pz, ax, az, bx, bz) <= rSq) return true;
  if (distSqToSegment2D(px, pz, bx, bz, cx, cz) <= rSq) return true;
  if (distSqToSegment2D(px, pz, cx, cz, ax, az) <= rSq) return true;

  return false;
}

/**
 * Exact 2D (XZ) triangle-vs-oriented-bounding-box (OBB) overlap test via SAT.
 * Tests both OBB local axes and all 3 triangle edge normals, handling small OBBs
 * strictly inside a large triangle as well as edge/vertex overlaps.
 */
export function triangleIntersectsObbXZ(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  obb: MouthFootprintObbXZ,
): boolean {
  const ux = obb.ux;
  const uz = obb.uz;
  const vx = -uz;
  const vz = ux;
  const hl = obb.halfLen;
  const hw = obb.halfWidth;

  // Test axis helper: returns true if separated on (nx, nz)
  const separatedOn = (nx: number, nz: number): boolean => {
    const oProj = obb.cx * nx + obb.cz * nz;
    const oRad =
      hl * Math.abs(ux * nx + uz * nz) +
      hw * Math.abs(vx * nx + vz * nz);
    const p0 = ax * nx + az * nz;
    const p1 = bx * nx + bz * nz;
    const p2 = cx * nx + cz * nz;
    const tMin = Math.min(p0, p1, p2);
    const tMax = Math.max(p0, p1, p2);
    return tMax < oProj - oRad || tMin > oProj + oRad;
  };

  if (separatedOn(ux, uz)) return false;
  if (separatedOn(vx, vz)) return false;
  if (separatedOn(-(bz - az), bx - ax)) return false;
  if (separatedOn(-(cz - bz), cx - bx)) return false;
  if (separatedOn(-(az - cz), ax - cx)) return false;
  return true;
}

/** Exact XZ overlap test against either an oriented hillside mouth slot or a shaft disc. */
export function triangleIntersectsFootprintXZ(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  fp: MouthFootprintXZ,
): boolean {
  if (fp.kind === 'disc') {
    return triangleIntersectsCircleXZ(ax, az, bx, bz, cx, cz, fp.cx, fp.cz, fp.radius);
  }
  return triangleIntersectsObbXZ(ax, az, bx, bz, cx, cz, fp);
}

/**
 * Returns the 4 world XZ corners of a MouthFootprintObbXZ (ordered CCW/loop for wireframes).
 */
export function getFootprintObbCornersXZ(obb: MouthFootprintObbXZ): Array<[number, number]> {
  const vx = -obb.uz;
  const vz = obb.ux;
  const dx = obb.ux * obb.halfLen;
  const dz = obb.uz * obb.halfLen;
  const rx = vx * obb.halfWidth;
  const rz = vz * obb.halfWidth;
  return [
    [obb.cx - dx - rx, obb.cz - dz - rz],
    [obb.cx + dx - rx, obb.cz + dz - rz],
    [obb.cx + dx + rx, obb.cz + dz + rz],
    [obb.cx - dx + rx, obb.cz - dz + rz],
  ];
}

/**
 * Computes the oriented surface hole footprint for an entrance.
 * For hillside entrances, walks along the throat from downhill mouth inward and
 * stops cutting where the terrain rises solidly above the arch roof so the
 * hillside crest stays intact over the tunnel interior.
 */
export function getEntranceMouthFootprint(
  entrance: CaveEntrance,
  heightAt?: (wx: number, wz: number) => number,
  fadePadM = CAVE_THROAT_FADE_PAD_M,
): MouthFootprintXZ {
  if (entrance.kind === 'shaft') {
    return {
      kind: 'disc',
      cx: entrance.position.x,
      cz: entrance.position.z,
      radius: entrance.radius + CAVE_HOLE_RADIUS_PAD_M,
    };
  }

  // Portal redesign: terrain hole = portal plan footprint (apron + cut trench)
  if (heightAt) {
    const portal = buildEntrancePortal(entrance, heightAt);
    if (portal) return getPortalFootprintXZ(portal);
  }

  const th = resolveEntranceThroat(entrance);
  const halfWidth = th.halfWidth + fadePadM;
  const breachEndS = Math.min(th.length, CAVE_THROAT_OUTWARD_EXT_M + 8.5);
  const s0 = -1.0;
  const s1 = Math.max(s0 + 6.0, Math.min(th.length, breachEndS));
  const midS = (s0 + s1) * 0.5;
  return {
    kind: 'obb',
    cx: th.start.x + th.dirX * midS,
    cz: th.start.z + th.dirZ * midS,
    ux: th.dirX,
    uz: th.dirZ,
    halfLen: (s1 - s0) * 0.5,
    halfWidth,
  };
}

/**
 * Returns the axis-aligned XZ bounding box of a MouthFootprintXZ (for fast grid loops).
 */
export function getFootprintAabbXZ(fp: MouthFootprintXZ): HoleBoundsXZ {
  if (fp.kind === 'disc') {
    return {
      minX: fp.cx - fp.radius,
      maxX: fp.cx + fp.radius,
      minZ: fp.cz - fp.radius,
      maxZ: fp.cz + fp.radius,
    };
  }
  const ex = Math.abs(fp.ux) * fp.halfLen + Math.abs(fp.uz) * fp.halfWidth;
  const ez = Math.abs(fp.uz) * fp.halfLen + Math.abs(fp.ux) * fp.halfWidth;
  return {
    minX: fp.cx - ex,
    maxX: fp.cx + ex,
    minZ: fp.cz - ez,
    maxZ: fp.cz + ez,
  };
}

/** Returns true if the XZ triangle overlaps any entrance footprint in `footprints`. */
export function triangleIntersectsAnyFootprint(
  footprints: ReadonlyArray<MouthFootprintXZ>,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
): boolean {
  for (let i = 0; i < footprints.length; i++) {
    if (triangleIntersectsFootprintXZ(ax, az, bx, bz, cx, cz, footprints[i])) {
      return true;
    }
  }
  return false;
}

/** Backward-compatible disc overlap test across a list of entrances. */
export function triangleIntersectsAnyHole(
  entrances: ReadonlyArray<CaveEntrance>,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  padM: number,
): boolean {
  for (let i = 0; i < entrances.length; i++) {
    const e = entrances[i];
    if (
      triangleIntersectsCircleXZ(
        ax,
        az,
        bx,
        bz,
        cx,
        cz,
        e.position.x,
        e.position.z,
        e.radius + padM,
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Computes the exact XZ bounding box of all LOD0 grid triangles removed for
 * `fp` on a world-aligned grid of spacing `gridStepM` anchored at `(gridOriginX, gridOriginZ)`.
 * Matches cellMesh.ts diagonal split: (a, c, b) and (b, c, d).
 */
export function computeRemovedBoundsForFootprint(
  fp: MouthFootprintXZ,
  gridOriginX: number,
  gridOriginZ: number,
  gridStepM: number,
): HoleBoundsXZ {
  const ab = getFootprintAabbXZ(fp);
  const ix0 = Math.floor((ab.minX - gridOriginX) / gridStepM);
  const ix1 = Math.floor((ab.maxX - gridOriginX) / gridStepM);
  const iz0 = Math.floor((ab.minZ - gridOriginZ) / gridStepM);
  const iz1 = Math.floor((ab.maxZ - gridOriginZ) / gridStepM);

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const expand = (x: number, z: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  };

  for (let iz = iz0; iz <= iz1; iz++) {
    const z0 = gridOriginZ + iz * gridStepM;
    const z1 = z0 + gridStepM;
    for (let ix = ix0; ix <= ix1; ix++) {
      const x0 = gridOriginX + ix * gridStepM;
      const x1 = x0 + gridStepM;
      if (triangleIntersectsFootprintXZ(x0, z0, x0, z1, x1, z0, fp)) {
        expand(x0, z0);
        expand(x0, z1);
        expand(x1, z0);
      }
      if (triangleIntersectsFootprintXZ(x1, z0, x0, z1, x1, z1, fp)) {
        expand(x1, z0);
        expand(x0, z1);
        expand(x1, z1);
      }
    }
  }

  if (!Number.isFinite(minX)) {
    return {
      minX: ab.minX - gridStepM,
      maxX: ab.maxX + gridStepM,
      minZ: ab.minZ - gridStepM,
      maxZ: ab.maxZ + gridStepM,
    };
  }
  return { minX, maxX, minZ, maxZ };
}

/** Collects all removed grid triangles (world XZ coords) for a given MouthFootprintXZ. */
export function collectRemovedTrianglesForFootprintXZ(
  fp: MouthFootprintXZ,
  gridOriginX: number,
  gridOriginZ: number,
  gridStepM: number,
): Array<[number, number, number, number, number, number]> {
  const ab = getFootprintAabbXZ(fp);
  const ix0 = Math.floor((ab.minX - gridOriginX) / gridStepM);
  const ix1 = Math.floor((ab.maxX - gridOriginX) / gridStepM);
  const iz0 = Math.floor((ab.minZ - gridOriginZ) / gridStepM);
  const iz1 = Math.floor((ab.maxZ - gridOriginZ) / gridStepM);

  const out: Array<[number, number, number, number, number, number]> = [];
  for (let iz = iz0; iz <= iz1; iz++) {
    const z0 = gridOriginZ + iz * gridStepM;
    const z1 = z0 + gridStepM;
    for (let ix = ix0; ix <= ix1; ix++) {
      const x0 = gridOriginX + ix * gridStepM;
      const x1 = x0 + gridStepM;
      if (triangleIntersectsFootprintXZ(x0, z0, x0, z1, x1, z0, fp)) {
        out.push([x0, z0, x0, z1, x1, z0]);
      }
      if (triangleIntersectsFootprintXZ(x1, z0, x0, z1, x1, z1, fp)) {
        out.push([x1, z0, x0, z1, x1, z1]);
      }
    }
  }
  return out;
}

/** Backward-compatible disc helper computing removed-triangle XZ bounds. */
export function computeEntranceRemovedHoleBounds(
  entrance: CaveEntrance,
  gridOriginX: number,
  gridOriginZ: number,
  gridStepM: number,
  holePadM: number,
): HoleBoundsXZ {
  return computeRemovedBoundsForFootprint(
    {
      kind: 'disc',
      cx: entrance.position.x,
      cz: entrance.position.z,
      radius: entrance.radius + holePadM,
    },
    gridOriginX,
    gridOriginZ,
    gridStepM,
  );
}

/** Backward-compatible disc helper collecting removed triangles. */
export function collectRemovedTrianglesXZ(
  entrance: CaveEntrance,
  gridOriginX: number,
  gridOriginZ: number,
  gridStepM: number,
  holePadM: number,
): Array<[number, number, number, number, number, number]> {
  return collectRemovedTrianglesForFootprintXZ(
    {
      kind: 'disc',
      cx: entrance.position.x,
      cz: entrance.position.z,
      radius: entrance.radius + holePadM,
    },
    gridOriginX,
    gridOriginZ,
    gridStepM,
  );
}
