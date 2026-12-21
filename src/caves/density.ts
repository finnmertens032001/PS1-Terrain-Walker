/**
 * Seamless 3D cave density field, surface opening falloff, gradient normals,
 * and fast opening-footprint predicates (for terrain holes & vegetation exclusion).
 * Pure TypeScript — zero Three.js dependencies.
 */

import { clamp } from '../core/math';
import {
  CAVE_ENTRANCE_RING_FADE_M,
  CAVE_OVERLAP_MARGIN_M,
} from './constants';
import type { CaveCarveField } from './carveField';
import type { CaveEntrance, CaveWorldData } from './types';

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Collects entrances whose expanded XZ footprint intersects [minX..maxX, minZ..maxZ]. */
export function getEntrancesNearBounds(
  caves: CaveWorldData,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  padM = 0,
): CaveEntrance[] {
  const out: CaveEntrance[] = [];
  for (let i = 0; i < caves.systems.length; i++) {
    const sys = caves.systems[i];
    const sb = sys.bounds;
    if (sb.maxX + padM < minX || sb.minX - padM > maxX || sb.maxZ + padM < minZ || sb.minZ - padM > maxZ) {
      continue;
    }
    for (let j = 0; j < sys.entrances.length; j++) {
      const e = sys.entrances[j];
      const r = e.radius + padM;
      if (
        e.position.x + r >= minX &&
        e.position.x - r <= maxX &&
        e.position.z + r >= minZ &&
        e.position.z - r <= maxZ
      ) {
        out.push(e);
      }
    }
  }
  return out;
}

/**
 * Returns true if (wx, wz) falls inside any cave entrance footprint expanded by `marginM`.
 * Used for vegetation exclusion and terrain hole-cutting.
 */
export function isPointInCaveOpening(
  caves: CaveWorldData,
  wx: number,
  wz: number,
  marginM = 0,
): boolean {
  for (let i = 0; i < caves.systems.length; i++) {
    const sys = caves.systems[i];
    const sb = sys.bounds;
    const p = marginM + 6;
    if (wx < sb.minX - p || wx > sb.maxX + p || wz < sb.minZ - p || wz > sb.maxZ + p) continue;
    for (let j = 0; j < sys.entrances.length; j++) {
      const e = sys.entrances[j];
      const r = e.radius + marginM;
      const dx = wx - e.position.x;
      const dz = wz - e.position.z;
      if (dx * dx + dz * dz <= r * r) return true;
    }
  }
  return false;
}

/**
 * Returns true if (wx, wz) falls inside an opening's **hole** footprint where
 * heightfield triangles should be removed so the 3D cave mouth is exposed.
 * Uses a slightly tight radius so intact terrain overlaps cleanly on top of the
 * cave mesh's outer margin ring with zero cracks.
 */
export function isPointInOpeningHole(
  entrances: ReadonlyArray<CaveEntrance>,
  wx: number,
  wz: number,
  extraPadM = 0,
): boolean {
  for (let i = 0; i < entrances.length; i++) {
    const e = entrances[i];
    const r = Math.max(2.0, e.radius + extraPadM);
    const dx = wx - e.position.x;
    const dz = wz - e.position.z;
    if (dx * dx + dz * dz <= r * r) return true;
  }
  return false;
}

/**
 * Smooth entrance-ring falloff multiplier applied ONLY near the ground surface
 * (depth < 12 m) so `carve` fades cleanly to 0 across the terrain seam ring while
 * keeping deep underground tunnels 100% untouched.
 */
export function entranceRingFade(
  entrances: ReadonlyArray<CaveEntrance>,
  x: number,
  y: number,
  z: number,
  surfY: number,
): number {
  const depth = surfY - y;
  // Deeper underground, never attenuate tunnel carve
  if (depth >= 12 || entrances.length === 0) return 1.0;

  // Check strongest influence among nearby openings
  let best = 0;
  for (let i = 0; i < entrances.length; i++) {
    const e = entrances[i];
    const dx = x - e.position.x;
    const dz = z - e.position.z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    const inner = e.radius + 2.5;
    const outer = inner + CAVE_ENTRANCE_RING_FADE_M;
    if (dist <= inner) {
      best = 1.0;
      break;
    }
    if (dist < outer) {
      const f = 1.0 - smoothstep(inner, outer, dist);
      if (f > best) best = f;
    }
  }

  // Blend smoothly from surface-gated ring fade (at depth=0) to full carve (depth>=12)
  const depthBlend = smoothstep(5.0, 12.0, depth);
  return best + (1.0 - best) * depthBlend;
}

/**
 * Evaluates effective carve depth with smooth opening-collar attenuation near the surface.
 */
export function sampleEffectiveCarve(
  field: CaveCarveField,
  nearbyEntrances: ReadonlyArray<CaveEntrance>,
  surfY: number,
  x: number,
  y: number,
  z: number,
): number {
  const raw = field.caveCarve(x, y, z);
  if (raw <= 0) return 0;
  const fade = entranceRingFade(nearbyEntrances, x, y, z, surfY);
  return raw * fade;
}

const MAX_CAVE_SDF_M = 16.0;

/**
 * Continuous 3D solid density field using true CSG subtraction:
 *   terrainSolid = surfaceHeight(x, z) - y
 *   solid(x, y, z) = min(terrainSolid, effectiveCaveSdf(x, y, z))
 * Positive = solid rock/ground, negative = open air or hollow cave void.
 * Outside every cave (or outside the surface entrance collar), equals the
 * exact heightfield `surfaceHeight(x, z) - y`.
 */
export function sampleSolidDensity(
  field: CaveCarveField,
  nearbyEntrances: ReadonlyArray<CaveEntrance>,
  heightAt: (wx: number, wz: number) => number,
  x: number,
  y: number,
  z: number,
): number {
  const surfY = heightAt(x, z);
  const terrainSolid = surfY - y;
  const rawSdf = field.caveSignedDistance(x, y, z, MAX_CAVE_SDF_M);
  if (rawSdf >= MAX_CAVE_SDF_M) return terrainSolid;
  const fade = entranceRingFade(nearbyEntrances, x, y, z, surfY);
  // Outside the entrance collar near the surface, push caveSdf into solid rock
  const caveSdf = rawSdf + (1.0 - fade) * MAX_CAVE_SDF_M;
  return terrainSolid < caveSdf ? terrainSolid : caveSdf;
}

/**
 * Smooth unit normal pointing from solid -> air/void (`normalize(-grad(solid))`).
 * Where carve == 0, equals the exact heightfield surface normal so lighting is
 * continuous across the cave/terrain seam.
 */
export function sampleSolidNormal(
  field: CaveCarveField,
  nearbyEntrances: ReadonlyArray<CaveEntrance>,
  heightAt: (wx: number, wz: number) => number,
  x: number,
  y: number,
  z: number,
  eps = 1.6,
): [number, number, number] {
  const dx =
    sampleSolidDensity(field, nearbyEntrances, heightAt, x + eps, y, z) -
    sampleSolidDensity(field, nearbyEntrances, heightAt, x - eps, y, z);
  const dy =
    sampleSolidDensity(field, nearbyEntrances, heightAt, x, y + eps, z) -
    sampleSolidDensity(field, nearbyEntrances, heightAt, x, y - eps, z);
  const dz =
    sampleSolidDensity(field, nearbyEntrances, heightAt, x, y, z + eps) -
    sampleSolidDensity(field, nearbyEntrances, heightAt, x, y, z - eps);
  const nx = -dx;
  const ny = -dy;
  const nz = -dz;
  const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (len < 1e-6) return [0, 1, 0];
  return [nx / len, ny / len, nz / len];
}

/** Fast helper checking whether a terrain cell intersects any opening overlap ring. */
export function cellHasCaveOpening(
  caves: CaveWorldData,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  padM = CAVE_OVERLAP_MARGIN_M,
): boolean {
  return getEntrancesNearBounds(caves, minX, maxX, minZ, maxZ, padM).length > 0;
}
